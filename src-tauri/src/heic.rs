//! HEIC photos to JPEG with Windows' own decoder (Windows Imaging Component). Needs the HEIF and HEVC
//! extensions, which Windows 11 PCs usually have.

use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode, ExifOrientationMode};
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

fn convert(path: &std::path::Path) -> Result<String, Box<dyn std::error::Error>> {
    let bytes = std::fs::read(path)?;
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(&bytes)?;
    writer.StoreAsync()?.join()?;
    writer.FlushAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
    let (w, h) = (decoder.OrientedPixelWidth()?, decoder.OrientedPixelHeight()?);
    // Long side capped like on the phone: 8192 pixels is more than any page needs.
    let k = (8192.0 / w.max(h) as f64).min(1.0);
    let transform = BitmapTransform::new()?;
    let (sw, sh) = ((decoder.PixelWidth()? as f64 * k).round() as u32, (decoder.PixelHeight()? as f64 * k).round() as u32);
    let (ow, oh) = ((w as f64 * k).round() as u32, (h as f64 * k).round() as u32);
    transform.SetScaledWidth(sw)?;
    transform.SetScaledHeight(sh)?;
    let pixels = decoder
        .GetPixelDataTransformedAsync(BitmapPixelFormat::Rgba8, BitmapAlphaMode::Ignore, &transform, ExifOrientationMode::RespectExifOrientation, ColorManagementMode::ColorManageToSRgb)?
        .join()?
        .DetachPixelData()?;
    let out = format!("{}.jpg", path.to_string_lossy());
    jpeg_encoder::Encoder::new_file(&out, 92)?.encode(&pixels, u16::try_from(ow)?, u16::try_from(oh)?, jpeg_encoder::ColorType::Rgba)?;
    Ok(out)
}

/// The JPEG's path, or an error if Windows can't decode the file.
#[tauri::command]
pub async fn heic_to_jpeg(path: String) -> Result<String, String> {
    let input = crate::output::in_work_dir(&path)?;
    tauri::async_runtime::spawn_blocking(move || convert(&input).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

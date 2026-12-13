# Saves Office files (.docx / .pptx) as PDF with the real Word / PowerPoint (COM), one job per file with a time limit.
# office.ps1 -Path <folder or file> -Out <folder>
param([string]$Path, [string]$Out)
New-Item -ItemType Directory -Force $Out | Out-Null
$outDir = (Resolve-Path $Out).Path
Get-ChildItem -Path $Path -File | Where-Object { $_.Extension -in '.docx', '.pptx' } | ForEach-Object {
  $f = $_
  $job = Start-Job -ArgumentList $f.FullName, (Join-Path $outDir ($f.BaseName + '.pdf')) -ScriptBlock {
    param($src, $pdf)
    if ($src -like '*.docx') {
      $app = New-Object -ComObject Word.Application; $app.DisplayAlerts = 0
      $d = $app.Documents.Open($src, $false, $true)
      $d.ExportAsFixedFormat($pdf, 17); $d.Close($false); $app.Quit()
    } else {
      $app = New-Object -ComObject PowerPoint.Application
      $p = $app.Presentations.Open($src, -1, 0, 0)
      $p.SaveAs($pdf, 32); $p.Close(); $app.Quit()
    }
  }
  if (Wait-Job $job -Timeout 240) { try { Receive-Job $job -ErrorAction Stop; "ok   $($f.Name)" } catch { "FAIL $($f.Name): $_" } }
  else { "TIMEOUT $($f.Name)"; Get-Process WINWORD, POWERPNT -ErrorAction SilentlyContinue | Where-Object { $_.StartTime -gt $job.PSBeginTime } | Stop-Process -Force -Confirm:$false }
  Remove-Job $job -Force
}

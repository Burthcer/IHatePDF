# Builds a formatted workbook with the real Excel and exports it to PDF: excel.ps1 -Out <folder>
param([string]$Out)
New-Item -ItemType Directory -Force $Out | Out-Null
$dir = (Resolve-Path $Out).Path
$x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false
try {
  $wb = $x.Workbooks.Add()
  $s = $wb.Worksheets.Item(1); $s.Name = 'Sales'
  $s.Range('A1').Value2 = 'Quarterly Sales 2026'; $s.Range('A1:E1').Merge(); $s.Range('A1').Font.Size = 16; $s.Range('A1').Font.Bold = $true; $s.Range('A1').HorizontalAlignment = -4108
  $head = 'Region', 'Q1', 'Q2', 'Q3', 'Total'
  for ($c = 0; $c -lt 5; $c++) { $s.Cells.Item(3, $c + 1).Value2 = $head[$c] }
  $s.Range('A3:E3').Interior.Color = 0x5F3A1F; $s.Range('A3:E3').Font.Color = 0xFFFFFF; $s.Range('A3:E3').Font.Bold = $true
  $rows = @(('North', 1200, 1350, 1500), ('South', 980, 1100, 1250), ('East', 760, 820, 990), ('West', 1430, 1380, 1620))
  $r = 4
  foreach ($row in $rows) { for ($c = 0; $c -lt 4; $c++) { $s.Cells.Item($r, $c + 1).Formula = [string]$row[$c] }; $s.Cells.Item($r, 5).Formula = "=SUM(B$($r):D$($r))"; $r++ }
  $s.Range('A8').Value2 = 'All'; foreach ($c in 'B', 'C', 'D', 'E') { $s.Range("$($c)8").Formula = "=SUM($($c)4:$($c)7)" }
  $s.Range('A8:E8').Font.Bold = $true; $s.Range('A8:E8').Interior.Color = 0xF3E2D9
  $s.Range('B4:E8').NumberFormat = '#,##0.00'
  $s.Range('A3:E8').Borders.LineStyle = 1
  $s.Columns.Item(1).ColumnWidth = 18; $s.Range('B:E').ColumnWidth = 14
  $s.Range('A10').Value2 = 'Growth'; $s.Range('B10').Value2 = 0.123; $s.Range('B10').NumberFormat = '0.0%'
  $s.Range('A11').Value2 = 'Date'; $s.Range('B11').Formula = '=DATE(2026,12,13)'; $s.Range('B11').NumberFormat = 'dd mmm yyyy'
  $t = $wb.Worksheets.Add([Type]::Missing, $s); $t.Name = 'Notes'
  $t.Range('A1').Value2 = 'Item'; $t.Range('B1').Value2 = 'Note'; $t.Range('A1:B1').Font.Bold = $true
  $t.Range('A2').Value2 = 'Pricing'; $t.Range('B2').Value2 = 'Prices rise 4% from April; tell distributors early.'; $t.Range('B2').WrapText = $true
  $t.Range('A3').Value2 = 'Stock'; $t.Range('B3').Value2 = 'East warehouse is short of toner.'
  $t.Columns.Item(1).ColumnWidth = 14; $t.Columns.Item(2).ColumnWidth = 40
  $wb.SaveAs("$dir\sales.xlsx", 51)
  $wb.ExportAsFixedFormat(0, "$dir\sales.pdf")
  $wb.Close($false)
} finally { $x.Quit() }
"made sales.xlsx"

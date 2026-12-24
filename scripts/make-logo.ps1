# logo.png（白地に黒）から、余白を除いた透過ゴールド版とアプリアイコンを作る。元画像は変更しない。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices;
public static class Logo {
  // 黒さを不透明度にしてゴールドで塗り、描画範囲を返す
  public static Bitmap Gold(string path, int fromX, out Rectangle bounds) {
    using (var src = new Bitmap(path)) {
      int w = src.Width, h = src.Height, x0 = w, y0 = h, x1 = 0, y1 = 0;
      var dst = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      var r = new Rectangle(0, 0, w, h);
      var a = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      var b = dst.LockBits(r, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      var p = new byte[a.Stride * h]; Marshal.Copy(a.Scan0, p, 0, p.Length);
      for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
        int i = y * a.Stride + x * 4;
        int alpha = x < fromX ? 0 : (255 - (p[i] + p[i+1] + p[i+2]) / 3) * p[i+3] / 255;
        p[i] = 0x7A; p[i+1] = 0xB5; p[i+2] = 0xD9; p[i+3] = (byte)alpha;
        if (alpha > 40) { x0 = Math.Min(x0, x); x1 = Math.Max(x1, x); y0 = Math.Min(y0, y); y1 = Math.Max(y1, y); }
      }
      Marshal.Copy(p, 0, b.Scan0, p.Length); src.UnlockBits(a); dst.UnlockBits(b);
      bounds = Rectangle.FromLTRB(x0, y0, x1 + 1, y1 + 1);
      return dst;
    }
  }
}
'@
$root = Split-Path $PSScriptRoot
New-Item -ItemType Directory -Force "$root\public", "$root\src\assets" | Out-Null

function Save-Art($bitmap, $bounds, [int]$w, [int]$h, [double]$fill, $background, $path) {
  $out = New-Object Drawing.Bitmap $w, $h
  $g = [Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'
  if ($background) { $g.Clear([Drawing.ColorTranslator]::FromHtml($background)) }
  $scale = [Math]::Min($w * $fill / $bounds.Width, $h * $fill / $bounds.Height)
  $dw = $bounds.Width * $scale; $dh = $bounds.Height * $scale
  $dest = New-Object Drawing.RectangleF (($w - $dw) / 2), (($h - $dh) / 2), $dw, $dh
  $g.DrawImage($bitmap, $dest, [Drawing.RectangleF]$bounds, 'Pixel')
  $g.Dispose(); $out.Save($path, [Drawing.Imaging.ImageFormat]::Png); $out.Dispose()
}

$b = [Drawing.Rectangle]::Empty
$logo = [Logo]::Gold("$root\logo.png", 0, [ref]$b)
Save-Art $logo $b 640 ([int](640 * $b.Height / $b.Width)) 1 $null "$root\src\assets\logo-navy.png"
$logo.Dispose()
# ティーポットだけをアイコンにする
$pot = [Logo]::Gold("$root\logo.png", 1690, [ref]$b)
foreach ($size in 180, 192, 512) { Save-Art $pot $b $size $size 0.62 '#14213D' "$root\public\icon-$size.png" }
$pot.Dispose()

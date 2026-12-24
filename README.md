# STAFF OS AI

Mağaza işçilərinin fasilə, icazə, istirahət və gəlməmə uçotu. Telefona proqram kimi qurulur, internetsiz də işləyir.

Ünvan: https://esqin19920904-pixel.github.io/staff-os-ai/

## Fayllar
- `index.html`: proqramın özü
- `sw.js`: internetsiz işləmə və bildirişlər
- `manifest.json`, `icon-*.png`: telefona quraşdırma və ikon

Server (Cloudflare Worker `staffos-sync` + D1 baza `staffos`) ayrıca saxlanılır.

## Hesablar
- **Administrator**: hər şey
- **İdarəçi**: fasilə, icazə, istirahət, gəlməmə və çıxış yazır. Düzəliş, silmə, işçilər və parametrlər bağlıdır.

## Yeni telefon
1. Ünvanı Chrome-da aç, **Mövcud bazaya qoşul** bas.
2. Sinxron açarını yaz (kağızdadır, buraya yazma).
3. Öz adın və parolunla daxil ol.
4. Chrome menyusu ⋮ → **Ana ekrana əlavə et**.

## Yeniləmə
Yeni faylı eyni adla **Upload files** ilə yüklə. Açıq telefonlarda "Yenilə" düyməsi çıxır. Versiya Sistem bölməsinin altında yazılır.

## Ehtiyat nüsxə
Həftədə bir dəfə: Sistem → Backup → JSON ixrac.

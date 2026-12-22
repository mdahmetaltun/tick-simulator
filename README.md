# KeneLazer 3B Optik Kamera & Gerçek AI Simülatörü

KeneLazer optik kene mücadele sisteminin (`kenelazer-sunum`) ve eğitilmiş PyTorch ResNet18 sınıflandırıcısının (`keneler`) birleştirildiği gerçek zamanlı 3B WebGL + Yapay Zekâ simülatörü.

## Özellikler
- **Gerçek PyTorch ResNet18 Modelleri (Canlı Çıkarım):** `models/tick_detector_model.pt` (4 sınıf: Kene / Akar / Diğer Böcek / Alakasız) ve `models/genus_model.pt` (Cins sınıflandırıcı) Apple MPS / CPU üzerinde doğrudan simülasyonun 3B koaksiyel kamerasından alınan gerçek kırpıntılarla çalışır.
- **Üç Gerçek 3B Kamera Görüşü:**
  - **CM3 Geniş Kamera (1,0 m):** 0,70 × 0,70 m mat örtü ve etrafındaki sallanan 3B çimenlerin üstten görünümü, ±19,3° tarama sınırı ve canlı takip kutuları.
  - **3B Saha Görünümü (Orbit):** Alüminyum kazık, 80 W güneş paneli, IP65 optik kafa, 27° güvenlik konisi ve hedefe ateşlenen 445 nm lazer ışını.
  - **HQ + 50 mm Koaksiyel Yakın Kamera (14 mm FOV):** Hedefe kilitlenen gerçek 3B telefoto kamera + OpenCV RGB/HOG/Canny/Kontur/Gri filtreleri.
- **Prosedürel 3B Kene Modelleri (`static/tick_model.js`):** 6 tür için gövde, skutum, festonlar, palpler ve 8 eklemli bacak gerçek geometri olarak kodla üretilir. Her kene tek çizim çağrısıdır; aynı türün bireyleri geometri ve dokuları paylaşır, model dosyası indirilmez.
- **Gerçek Kene ve Hedef Dışı Canlı Görselleri:** *Hyalomma marginatum*, *Ixodes ricinus*, *Rhipicephalus bursa*, *Dermacentor*, *Amblyomma*, *Ixodes* nimf, kırmızı akar (mite), uğur böceği, kurt örümceği, karınca, kuru yaprak + **kendi fotoğrafını yükleyip sahaya bırakma**.
- **Ortam & Optik Test Ayarları:** Mat+Çimen / Saf Çimen / Çalılık zeminleri, Gündüz / Bulutlu / Alacakaranlık aydınlatması, çimen yoğunluğu, optik bulanıklık/gürültü, karar eşiği (`t_high`), CO₂ + 38 °C çekim, 445 nm lazer gücü ve 24 GHz Radar emniyet kilidi.

## Çalıştırma

```bash
cd /Users/ahmetaltunm5/development/kene-simulator
.venv/bin/python server.py
```

Ardından tarayıcıda **http://127.0.0.1:8050** adresini açın.

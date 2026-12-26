# KeneLazer 3B Optik Kamera & Gerçek AI Simülatörü

KeneLazer optik kene mücadele sisteminin (`kenelazer-sunum`) ve eğitilmiş PyTorch ResNet18 sınıflandırıcısının (`keneler`) birleştirildiği gerçek zamanlı 3B WebGL + Yapay Zekâ simülatörü.

## Özellikler
- **Gerçek PyTorch ResNet18 Modelleri (Canlı Çıkarım):** `models/tick_detector_model.pt` (4 sınıf: Kene / Akar / Diğer Böcek / Alakasız) ve `models/genus_model.pt` (Cins sınıflandırıcı) Apple MPS / CPU üzerinde doğrudan simülasyonun 3B koaksiyel kamerasından alınan gerçek kırpıntılarla çalışır.
- **Üç Gerçek 3B Kamera Görüşü:**
  - **CM3 Geniş Kamera (1,0 m):** 0,70 × 0,70 m mat örtü ve etrafındaki sallanan 3B çimenlerin üstten görünümü, ±19,3° tarama sınırı ve canlı takip kutuları.
  - **3B Saha Görünümü (Orbit):** Alüminyum kazık, 80 W güneş paneli, IP65 optik kafa, 27° güvenlik konisi ve hedefe ateşlenen 445 nm lazer ışını.
  - **HQ + 50 mm Koaksiyel Yakın Kamera (14 mm FOV):** Hedefe kilitlenen gerçek 3B telefoto kamera + OpenCV RGB/HOG/Canny/Kontur/Gri filtreleri.
- **3B İnceleme Bölümü:** Üst çubuktaki "3B İnceleme" (veya listedeki küçük resim) her canlıyı stüdyo ışığında büyük boyda açar; döndürme, yakınlaşma, hazır bakış yönleri, yürüme ve lazer etkisi gösterilir.
- **Fotoğraftan 3B Canlı:** Yüklenen fotoğrafta ağız ucu, arka uç, gövde kenarı ve bir bacak işaretlenir; gövde ve desen fotoğraftan çıkarılıp (`photo_model.py`) kene, akar, örümcek, karınca veya böcek iskeletine giydirilir (`static/photo_modeler.js`). Kayıtlar `static/specimens/custom/` içinde tutulur, 3B İnceleme'den silinebilir.
- **Gerçekçi Zemin:** Kırıntılı toprak (`build_soil_texture.py` → `static/pbr/soil_crumb_*`) ile çim örtüsü doğal lekeler hâlinde karışır (`static/meadow_ground.js`). Üzerinde gölge alan ve düşüren ~190 bin çimen yaprağı, yonca, papatya, başak, saman, dal, yaprak ve taşlar vardır (`static/meadow_plants.js`).
- **Fotoğraf Dokulu 3B Modeller:** Kenelerin gövde konturu ve yüzey dokusu makro fotoğraflardan çıkarılır (`build_tick_textures.py` → `static/ticks/`) ve gerçek geometriye oturtulur (`static/tick_model.js`). Örümcek, karınca, uğur böceği, akar ve yaprak `static/insect_models.js` içinde kodla modellenir. Her canlı tek çizim çağrısıdır; aynı türün bireyleri geometri ve dokuları paylaşır.
- **Gerçek Kene ve Hedef Dışı Canlı Görselleri:** *Hyalomma marginatum*, *Ixodes ricinus*, *Rhipicephalus bursa*, *Dermacentor*, *Amblyomma*, *Ixodes* nimf, kırmızı akar (mite), uğur böceği, kurt örümceği, karınca, kuru yaprak + **kendi fotoğrafını yükleyip sahaya bırakma**.
- **Ortam & Optik Test Ayarları:** Mat+Çimen / Saf Çimen / Çalılık zeminleri, Gündüz / Bulutlu / Alacakaranlık aydınlatması, çimen yoğunluğu, optik bulanıklık/gürültü, karar eşiği (`t_high`), CO₂ + 38 °C çekim, 445 nm lazer gücü ve 24 GHz Radar emniyet kilidi.

## Drone modu (`/drone`)
Sabit cihazın direğindeki platformdan kalkan bir drone, 15 × 10 m'lik ev bahçesini 50 cm yükseklikten tarar, şüphelilerin üstüne iner ve kene olduğuna emin olursa lazerle vurur.

- **Kenelerin yerini bilmez.** 4K tarama karesinden renk ve biçime bakarak aday bulur (`static/drone/detector.js`), dar açılı kamerayla hızlıca bakar, şüpheliyse 30 cm'ye iner. Kararı `models/drone/` içindeki 10 Aralık 2026 modeli verir (`drone_service.py`). Üst üste iki karede ateş eşiğini geçmeyen hiçbir şeye ateş edilmez.
- **Sunum modu:** kene boyu 1–6 kat büyütülür, ateş eşiği 0,90'dır. **Test modu:** boy ve hız gerçek ölçüde kilitlidir, modelin kendi eşiği (0,977) geçerlidir; yalnız bu modun sonuçları ölçüm sayılır.
- **Güvenlik:** 4 m içine insan ya da hayvan girince lazer kapanır, drone yükselir ve bölge boşaldıktan sonra 60 sn kilitli kalır. İstenirse her atış elle onaylanır.
- **Model seçimi:** 10 Aralık 2026 modeli varsayılandır ve değiştirilmez (testler dosyanın özetini denetler). `models/drone/sim_tick_model.pt` varsa simülasyon görüntüleriyle de eğitilmiş ayrı sürüm menüde çıkar; onun simülasyondaki başarısı gerçek arazi başarısı değildir.
- **Kameralar:** otomatik, takip, drone gözü, yakın çekim, serbest.
- **Yanlış alarm denetimi:** model, toprak desenine de "kene" diyebiliyor. Mesafe ölçer lekenin çevresinden en az 0,8 mm yükseldiğini görmezse ateş edilmez.
- **Hız:** 0,25× ve 0,5× ağır çekim, 2× ve 4× hızlı.
- **Akıcılık:** görüntü 60 kare/sn'dir. Çim yoğunluğu ve netlik açılışta bilgisayara göre seçilir; drone'un kendi kamerası her bilgisayarda tam yoğun çimi görür. Yine de ağırsa `?px=1` netliği, `?cam=2560` tarama kamerasını, `?quality=0.5` bahçedeki bütün çimi azaltır (son ikisi algıyı da etkiler, ölçümde kullanma).
- **Testler:** `node --test tests/*.mjs` (uçuş, görev ve güvenlik kuralları), `.venv/bin/python -m pytest tests` (yapay zekâ servisi).

## Çalıştırma

```bash
cd /Users/ahmetaltunm5/development/kene-simulator
.venv/bin/python server.py
```

Ardından tarayıcıda **http://127.0.0.1:8050** adresini açın. Drone modu: **http://127.0.0.1:8050/drone**

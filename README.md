# 粉雪預報 PowderCast

免費的雪場降雪預報網頁，概念類似 snow-forecast，但完全用公開資料、不需要任何 API key，也不需要後端伺服器。

- **山頂／山腰／山腳分開預報**：新雪量（cm）、降雨、氣溫、風、凍結高度、雲量，分上午／下午／夜間三個時段。
- **日本雪場預設用氣象廳 MSM 模型**（5 km）：前 3–4 天用 MSM，之後自動接 GSM（「JMA 無縫」）。
- **模型比較**：同一個雪場並列 JMA MSM、JMA GSM、ECMWF、GFS、ICON、UKMO 的每日降雪。
- **全球約 4,300 個雪場**（日本約 490 個），可用中文、日文或英文搜尋（例如「二世谷」「野澤溫泉」「hakuba」）。
- 可**收藏**雪場、**自訂標高**（例如只看某條纜車的上下站），或用**座標自訂地點**。
- 可以「加到主畫面」當成手機 App 使用（PWA）。

## 怎麼用

用瀏覽器打開網站，在上方搜尋雪場即可。預報資料是從你的瀏覽器直接向 [Open-Meteo](https://open-meteo.com/) 取得。

### 在自己電腦上跑

因為使用 ES modules，需要用本機伺服器開啟（不能直接雙擊 `index.html`）：

```bash
python3 -m http.server 8000
```

然後打開 <http://localhost:8000>。

### 放上 GitHub Pages（免費網址）

1. 到 GitHub 這個 repo 的 **Settings → Pages**。
2. **Source** 選 **Deploy from a branch**，Branch 選放這些檔案的分支、資料夾選 `/ (root)`，按 Save。
3. 約一分鐘後會出現網址，例如 `https://<你的帳號>.github.io/snowforecast/`。

用手機打開這個網址，選「加入主畫面」，就會像 App 一樣全螢幕開啟。

## 山頂和山腳是怎麼算出來的

Open-Meteo 提供的 `snowfall` 在不同標高都是同一個數字（只有氣溫會依標高修正），所以本站自己計算：

1. 對同一個座標，分別指定山頂、山腰、山腳的標高取得預報，Open-Meteo 會依標高修正氣溫（約每 100 m 0.65 °C）。
2. 用各標高的氣溫與相對濕度算出**濕球溫度**，決定降水是雪、雨，或雨夾雪（濕球 ≤ 0 °C 全為雪，≥ 1.5 °C 全為雨）。
3. 雪的部分乘上**雪水比**換成積雪公分數：預設依氣溫自動估算（接近 0 °C 約 8:1，-12 °C 約 18:1），也可以改成固定 10:1 或保守的 7:1。
4. **凍結高度**由各氣壓層（1000–600 hPa）的溫度內插；**山頂風速**用該高度的自由大氣風（由 925/850/700 hPa 內插），山腳用地面 10 m 風。

時段劃分：上午 06–12、下午 12–18、夜間 18–翌日 06（雪場當地時間）。

## 關於日本 MSM 模型

- **MSM（メソモデル）** 是日本氣象廳的區域數值預報模式，解析度 5 km、每 3 小時更新一次，預報長度約 39–78 小時（00/12 UTC 那兩次跑到 78 小時）。
- **資料是否公開？** 氣象廳的原始 GPV 資料由「氣象業務支援センター」以實費方式提供（要付費）；京都大學生存圈研究所有保存備份，但主要提供教育研究用途。一般人最方便的方式是透過 **Open-Meteo 的免費 API**，它已經把 JMA 的 MSM 與 GSM 轉成好用的 JSON，本站就是用這個。
- **對日本比較準嗎？** 短期（約 3 天內）通常是：5 km 網格比全球模式（GFS 約 13 km、ECMWF 9 km）更能掌握日本海側的海效應降雪帶與山區地形。但它只預報 3–4 天，之後要看 GSM 或 ECMWF。最好的做法是看「模型比較」：各模型很接近時預報較可信，差很多時代表不確定性高。

## 資料來源與授權

- 天氣資料：[Weather data by Open-Meteo.com](https://open-meteo.com/)（CC BY 4.0），模型來源包括 JMA、ECMWF、NOAA、DWD、UK Met Office 等。Open-Meteo 的免費 API **僅限非商業用途**，每個 IP 每天約 10,000 次呼叫。
- 雪場位置與標高：[OpenSkiMap](https://openskimap.org/)，© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)（ODbL）。標高取自最低與最高的纜車站；不準的話可以在頁面上「調整標高」。

## 開發

```
index.html            頁面
css/style.css         樣式
js/app.js             介面與互動
js/api.js             Open-Meteo 請求與模型清單
js/snow.js            雨雪判別、雪水比、凍結高度、時段彙整（純函式）
js/resorts.js         雪場清單、搜尋與中文名稱
data/resorts.json     雪場資料（由腳本產生）
scripts/build_resorts.py  從 OpenSkiMap 重新產生 data/resorts.json
sw.js, manifest.webmanifest, icons/   PWA
tests/snow.test.js    單元測試
```

```bash
npm test                          # 執行單元測試（需要 Node.js 18 以上）
python3 scripts/build_resorts.py  # 更新雪場清單
```

更新程式或資料後，把 `sw.js` 裡的 `CACHE` 版本號加一，已安裝的使用者才會拿到新版。

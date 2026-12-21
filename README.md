# 粉雪預報 PowderCast

免費的雪場降雪預報網頁，概念類似 snow-forecast，但完全用公開資料、不需要任何 API key，也不需要後端伺服器。

- **山頂／山腰／山腳分開預報**：新雪量（cm）、降雨、氣溫、風、凍結高度、雲量，分上午／下午／夜間三個時段。
- **自動選模型**：日本雪場前約 3 天用氣象廳 MSM（5 km），之後接 ECMWF IFS（9 km）到約 15 天；其他地區由 Open-Meteo 依地區自動挑選。逐時段表會標出每個時段用的模型。
- **預報約 15 天**，並顯示未來 24 小時／72 小時／7 天／14 天累積新雪。第 8 天以後以淡色顯示，只適合看趨勢。
- **自動更新**：每次打開都抓最新資料；頁面開著時每 30 分鐘自動重新整理，並顯示各模型最新一輪是幾點起報。
- **實測降雪（日本、美國、加拿大）**：自動找雪場附近 40 km 內的觀測站，顯示目前積雪深、最近的降雪和前 7 天每日降雪；美國和加拿大另有本季累計。
- **降雪地圖**：按「降雪地圖」打開地圖，用顏色顯示日本、北美、歐洲、韓國・中國各地雪場附近下了（或將下）多少雪，可切換過去 7 天／3 天／24 小時和未來 24 小時／3 天／7 天。地圖下方有顏色對照（每個顏色約幾公分），旁邊列出新雪最多的 10 個雪場；點地圖上的雪場才會顯示數字，可以看它過去和未來的累積雪量，再一鍵打開它的預報。
- **模型比較**：同一個雪場並列 JMA MSM、JMA GSM、ECMWF、GFS、ICON、UKMO 未來 10 天的每日降雪。
- **全球約 4,300 個雪場**（日本約 490 個），可用中文、日文或英文搜尋（例如「二世谷」「野澤溫泉」「hakuba」）。
- 可**收藏**雪場（收藏列可以用「收藏」按鈕收合或展開）、**自訂標高**（例如只看某條纜車的上下站），或用**座標自訂地點**。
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

## 預報多久更新一次

不需要手動更新。網頁每次打開都會向 Open-Meteo 抓最新預報；開著不關的話，每 30 分鐘（或切回這個分頁時）會自動重新抓。各模型本身出新一輪的頻率：MSM 每 3 小時、ECMWF 和 GFS 每 6 小時，Open-Meteo 收到後通常 1–3 小時內就能取得。

需要手動的只有雪場清單（`data/resorts.json`），因為雪場位置和纜車很少變動；要更新時執行 `python3 scripts/build_resorts.py`。

## 實測降雪從哪裡來

每個雪場會自動挑 40 km 內、距離近且標高接近的 2 個站。

| 地區 | 資料來源 | 更新 | 說明 |
|---|---|---|---|
| 日本 | 氣象廳 AMeDAS（約 330 個測積雪的站） | 每小時 | 直接量降雪。站多在山下城鎮，數字接近山腳。只保留約 10 天，所以沒有本季累計。 |
| 美國 | USDA NRCS SNOTEL（約 900 個站，西部山區） | 每小時，晚約 2 小時 | 只量積雪深度，「積雪增加」由深度變化估計，會比實際降雪少一些（雪會被壓實）。站多在山腰，很接近滑雪區。 |
| 加拿大 | Environment and Climate Change Canada | 每天，晚 1–2 天 | 有量降雪的站顯示降雪，否則由積雪深估計。超過 5 天沒更新的站會略過。 |

- 雪場自己公布的積雪沒有統一的公開資料來源，各家網站格式都不同，所以沒有採用。
- 其他國家目前沒有實測資料（區塊會自動隱藏）。
- SNOTEL 站點清單存在 `data/snotel.json`，要更新時執行 `python3 scripts/build_snotel.py`。

## 降雪地圖怎麼算

- 每個地區取纜車數最多的雪場（日本、北美、歐洲各 250 個，韓國・中國 100 個），向 Open-Meteo 要它們**山頂標高**過去 7 天和未來 7 天的逐時氣溫、濕度和降水，再用和主預報一樣的方法算出新雪量。日本用氣象廳 MSM／GSM，其他地區用 Open-Meteo 自動選的模型。
- **過去的雪量也是用模型算的**，不是雪場實測（想看實測請看各雪場頁面的「實測降雪」）。
- 地圖上每個點是一個雪場，顏色代表它的新雪量（地圖下方的圖例寫出每個顏色是幾公分），點一下才顯示數字和各期間的累積量。點和點之間的色塊是用附近雪場的數值平滑推估的（高斯加權平均），離雪場越遠越淡，沒有雪場的地方就不上色。
- 結果在瀏覽器存一小時，打開地圖時才會去抓，所以不打開就不花查詢額度。每個雪場算一次 API 呼叫，看一個地區大約用掉 250 次（每天上限約 10,000 次、每分鐘約 600 次，所以短時間內連續切換很多地區可能要等一分鐘）。
- 地圖用 [MapLibre GL JS](https://maplibre.org/)（BSD 授權，放在 `vendor/maplibre/`）和 [OpenFreeMap](https://openfreemap.org/) 的免費底圖（不需要金鑰，也沒有用量限制），地形陰影來自 Natural Earth。

## 能預報多少天

- 主要預報約 **15 天**（ECMWF IFS 的上限；MSM 約 3 天）。
- 一般而言，降雪量在 **3 天內**比較可信，**4–7 天**可以看出大致會不會下，**8–15 天**只能看趨勢（例如冷氣團什麼時候來）。
- 再更長期（例如 30–45 天）只有系集或季節預報，只能給「比常年偏多／偏少」的機率，無法預報某一天會下多少雪。

## 關於日本 MSM 模型

- **MSM（メソモデル）** 是日本氣象廳的區域數值預報模式，解析度 5 km、每 3 小時更新一次，預報長度約 39–78 小時（00/12 UTC 那兩次跑到 78 小時）。
- **資料是否公開？** 氣象廳的原始 GPV 資料由「氣象業務支援センター」以實費方式提供（要付費）；京都大學生存圈研究所有保存備份，但主要提供教育研究用途。一般人最方便的方式是透過 **Open-Meteo 的免費 API**，它已經把 JMA 的 MSM 與 GSM 轉成好用的 JSON，本站就是用這個。
- **對日本比較準嗎？** 短期（約 3 天內）通常是：5 km 網格比全球模式（GFS 約 13 km、ECMWF 9 km）更能掌握日本海側的海效應降雪帶與山區地形。但它只預報約 3 天，所以本站之後改接 ECMWF。最好再看「模型比較」：各模型很接近時預報較可信，差很多時代表不確定性高。

## 資料來源與授權

- 天氣資料：[Weather data by Open-Meteo.com](https://open-meteo.com/)（CC BY 4.0），模型來源包括 JMA、ECMWF、NOAA、DWD、UK Met Office 等。Open-Meteo 的免費 API **僅限非商業用途**，每個 IP 每天約 10,000 次呼叫。
- 雪場位置與標高：[OpenSkiMap](https://openskimap.org/)，© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)（ODbL）。標高取自最低與最高的纜車站；不準的話可以在頁面上「調整標高」。
- 地圖底圖：[OpenFreeMap](https://openfreemap.org/) © [OpenMapTiles](https://openmaptiles.org/)，資料 © OpenStreetMap contributors；地形陰影 [Natural Earth](https://www.naturalearthdata.com/)（公有領域）；地圖程式 [MapLibre GL JS](https://maplibre.org/)（BSD-3-Clause）。

## 開發

```
index.html            頁面
css/style.css         樣式
js/app.js             介面與互動
js/api.js             Open-Meteo 請求與模型清單
js/snow.js            雨雪判別、雪水比、凍結高度、時段彙整（純函式）
js/resorts.js         雪場清單與搜尋
js/obs.js             實測降雪（AMeDAS、SNOTEL、ECCC）
js/rank.js            降雪地圖與排行的資料（各雪場過去／未來新雪量）
js/map.js             降雪地圖（MapLibre）與顏色色塊
vendor/maplibre/      MapLibre GL JS 5（原樣複製，含授權）
data/resorts.json     雪場資料（由腳本產生）
data/snotel.json      SNOTEL 站點（由腳本產生）
scripts/build_resorts.py  從 OpenSkiMap 重新產生 data/resorts.json
scripts/build_snotel.py   從 NRCS 重新產生 data/snotel.json
sw.js, manifest.webmanifest, icons/   PWA
tests/*.test.js       單元測試
```

```bash
npm test                          # 執行單元測試（需要 Node.js 18 以上）
python3 scripts/build_resorts.py  # 更新雪場清單
python3 scripts/build_snotel.py   # 更新 SNOTEL 站點清單
```

更新程式或資料後，把 `sw.js` 裡的 `CACHE` 版本號加一，已安裝的使用者才會拿到新版。

# Mokei MVP STATUS

更新: 2026-12-13 / ブランチ: `lane/stress-hardening`

## 作ったもの

- Electron + React + Three.js のデスクトップ MVP。
- 起動時に触れるサンプルシーン（立方体・円柱・球）。
- 基本形6種: 立方体、球、円柱、円錐、トーラス、平面。
- 形の一覧、選択、数値プロパティ（位置・回転・大きさ・名前・色）。
- ドラッグ操作: TransformControls による移動・回転・拡縮。数値入力も可能。
- 複製、削除、取り消し/やり直し（50手）。
- プロジェクト保存/読み込み（JSON、単一ファイル、版番号あり）、localStorage への自動保存。
- GLB/OBJ/STL の読み込みと書き出し。GLB/OBJ/STL の往復で形の数・位置・回転・大きさ・色・ワールド境界を自動検証。
- 日本語/英語 UI。言語は辞書ファイル追加で増やせる構造。
- 壊れた JSON/GLB/OBJ/STL で落ちない入力処理。外部参照を持つ GLB はオフライン要件に反するため拒否。
- オフライン強化: renderer に外部通信コードなし、CSP あり、Node integration なし、context isolation/sandbox あり。
- 性能対策: demand rendering（静止時は描かない）、基本形ジオメトリ共有、メッシュ差分更新、immutable スナップショット履歴+構造共有。
- `scripts/verify-electron.mjs`: Xvfb 上の実 Electron で起動・UI操作・言語切替・GLB往復・100個シーンを自動確認。

## 技術構成と選定理由の要約

第一候補どおり **Electron の殻 + Web技術の本体**。1コードベースで Windows/macOS/Linux を狙え、実行時依存は React/ReactDOM/Three.js のみ、完全オフライン、主要依存は MIT または MIT両立。詳細は `docs/ARCHITECTURE.md`。

## 自動検証の実測

### 単体/結合テスト

コマンド: `npm test -- --reporter=verbose`

- **33/33 passed**（2 test files。第2ラウンドで15件追加）
- 往復一致: GLB/OBJ/STL すべて pass（6 primitive を含むシーンで個数・変換・色・world bounds）
- 壊れた入力: corrupt GLB/OBJ/STL、外部参照GLB、誤形式/重複IDプロジェクトで pass
- 最初の成功シナリオ（box を置く→変形→GLB export→再読込→同じ形状）: pass
- 第1ラウンド時点の100個シーン core 実測: **editing 13.52ms、project serialize+parse 0.73ms**（第2ラウンド最終実行は共有ホスト負荷で editing 219.57ms、serialize+parse 8.24msまで悪化したが合格）
- 第2ラウンド最終実行のテスト全体時間: 21.30s（実行環境込み。テスト自体は10.61s）

### ビルド

コマンド: `npm run build`

- **pass**（TypeScript + Vite production build）
- 第2ラウンド最終実行の実測: 42.28s（負荷の高い共有環境。第1ラウンドでは12.58–36.01sの幅があった）
- 出力: `dist/index.html` 0.61kB、CSS 4.58kB、JS 832.39kB（gzip 225.78kB）
- Vite の chunk size warning はあるが、ローカル配布デスクトップアプリの初期 MVP では分割しない判断。

### Electron 起動 + UI + 往復 + 100個シーン

コマンド: `node scripts/verify-electron.mjs`

- **pass**
- 起動: `title=Mokei`、初期オブジェクト3、canvas 1
- 追加ボタン: 3→4 pass
- undo/redo: 4→3→4 pass
- UI操作: 複製 4→5、削除 5→4、色変更 `#112233`、数値入力 position.x=2.25 / rotation.x=30deg / scale.x=1.4 すべて pass
- 言語切替: 日本語・英語とも pass
- 最初の成功シナリオ（Electron 内で GLB export/import）: **pass、93ms**。5分制限を大きく下回る。変換値は往復後も一致（rotation は浮動小数で 0.35000000000000003）。負荷時の別実行でも1497ms。
- 100個配置: **88.40ms**（負荷時。別実行では6.8–6.9ms）
- 100個シーンでの1オブジェクト更新:
  - scene update median: **0.30ms**
  - renderer render median: **4.00ms**、max 4.20ms
  - input-to-render median: **301.60ms**。これは Xvfb + SwiftShader + 共有環境負荷のコンポジタ待ちを含む値で、アプリの描画コストではない。実行ごとに66.5–601.3msの幅があった。
  - 自動判定は update/render のアプリ制御可能な値を使い、pass。

### パッケージ

- Linux: `electron-builder --linux AppImage` **pass**。`release/Mokei-0.1.0.AppImage`（107MiB）生成。初回は package.json の deprecated `directories` 設定で失敗し、修正後に成功。一度だけ `app-builder ENOENT` が出たが、同一コマンド再試行で成功（以後未再発）。
- Windows: NSIS は Linux 環境に wine がなく **未作成**。`signAndEditExecutable=false` の zip クロスビルドは **pass**（`release/Mokei-0.1.0-win.zip`、110MiB。署名/実行メタデータ編集なし）。実機起動は未検証。
- macOS: この Linux 環境からは未検証。

## 起動確認

- Xvfb 上の Electron で production build を起動し、canvas 描画とスクリーンショット取得まで確認: **pass**。
- スクリーンショット: ローカル `artifacts/mokei-electron.png`（生成物。git には入れない）。

## 往復一致の可否

- GLB: pass
- OBJ: pass
- STL: pass
- STL metadata のブラウザ側 base64url decode（Node Buffer 非依存）も pass
- プロジェクト JSON: pass

## 大入力の実測（2026-12-13）

環境: Linux x86_64（kernel 7.0.0-56-generic）、Node v24.22.1。Electron UI ではなく core の入出力を `npm run test:stress` で直接計測した。Xvfb/SwiftShader は使っていない。共有ホスト上で他プロセス負荷が高く、時間値は実行ごとに大きく動くため、再現性のある絶対性能ではなくこの環境での実測値として読むこと。

計測方法: 入力生成は計時前に行い、import/parse・export/serialize・reimport を `performance.now()` で測定。メモリは `--expose-gc` 下で強制GCした Node プロセス RSS の増分で、10ms間隔サンプルの概算ピーク。往復一致は export→reimport 後のオブジェクト数・三角形数・頂点インデックス順に沿った量子化座標ハッシュの一致。プロジェクト JSON はこれに加えて serialize 後の文字列が元と完全一致することも確認した。

| 入力 | 入力サイズ / 三角形数 | 初回読み込み | 書き出し / serialize | 再読み込み | 出力サイズ | RSS増分概算 | 往復一致 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| プロジェクト JSON | 97.58MiB / 1,170,450 | parse 6.802s | serialize 4.383s | reparseは実施（個別計時なし） | 97.58MiB | +175.53MB | pass（文字列完全一致） |
| GLB | 99.91MiB / 970,000 | import 3.902s | export 9.505s | reimport 3.223s | 77.71MiB | +427.13MB | pass |
| OBJ | 28.36MiB / 1,000,000 | import 11.219s | export 4.577s | reimport 8.448s | 28.36MiB | +106.33MB | pass |
| バイナリSTL | 47.68MiB / 1,000,000 | import 2.584s | export 2.176s | reimport 2.607s | 47.68MiB | +342.46MB | pass |

このラウンドで、GLB export が内部保持用の頂点/インデックス配列を JSON extras へ重複して埋め込み100MiB上限を超える欠陥、巨大シーンのASCII STLが100MiBを超えて再読込できない欠陥を修正した。GLB/OBJ/STL/プロジェクト JSON について、途中切断・宣言長不一致・NaN/Infinity・float32範囲外座標・不正インデックスを既定値へ黙って置き換えず、理由付きで拒否する回帰テストも追加した。OBJ は有効な前方参照を受け付けるようにし、100万三角形の再読込は負荷下で約33sだった初期実測から8.448sへ改善した。

## 未検証項目

- Windows/macOS 実機での起動、表示、ファイルダイアログ、パッケージインストール/アンインストール。
- Windows NSIS インストーラ作成（wine 不足）。macOS dmg 作成。
- 実GPU環境での表示 latency。ここの環境は GPU なしの Xvfb/SwiftShader で、コンポジタ待ちが環境負荷に強く依存する。
- 初心者の真人間が「チュートリアルなしで5分以内」に到達するかの観察。自動シナリオは93ms–1.5sで通るが、発見可能性そのものは人間による評価が必要。
- 大入力を Electron UI 経由で開いたときの操作応答。core の入出力性能と往復一致は上記で実測したが、UI 上の編集体感は未検証。
- ドラッグ変形の実マウス操作は Three.js TransformControls 配線と数値/状態更新で確認したが、人間のポインタ操作そのものは自動再現していない。

## 反復で得た視点と捨てた前提

- 「常時描画が必要」は不要だった。静止時に描かない demand rendering の方がCPUを空け、MVP に合う。
- 「高分割プリミティブが必要」は過剰だった。球16x10などへ下げ、応答を優先した。滑らかさ調整は第2段候補。
- 「履歴スナップショットは毎回深い複製が必要」は誤り。immutable 更新にすれば構造共有でよい。100個編集が実測で大幅に速くなった。
- 「メッシュは毎回作り直す方が単純」は初期は正しいが、100個では不要なコスト。idベース差分更新へ変更した。
- 「GLBなら外部通信は起きない」は誤り。GLB JSON の外部 `uri` を検査して拒否する必要があった。
- 「STL metadata は base64url で済む」は browser 側で padding 不足になり得た。Node Buffer 非依存テストを追加して修正した。
- 「ヘッドレス環境の input-to-render latency をそのままアプリ性能とみなせる」は誤り。Xvfb/SwiftShader/共有負荷のコンポジタ待ちが支配するため、renderer render time と分けて記録する必要があった。
- 「配布設定は electron-builder 標準で一度で通る」は誤り。deprecated な `directories`、root sandbox、wine 不足は環境/設定として分けて扱う必要があった。

## 詰まった点

- root で Electron を起動する検証は `--no-sandbox` の位置と `ELECTRON_DISABLE_SANDBOX=1` が必要だった。
- `xvfb-run` 経由の検証プロセスが残ることがあったため、process group 単位で終了するように修正した。
- electron-builder は package.json 直下の `directories` を deprecated として拒否した。削除した。
- Windows NSIS は wine 不足で停止。同一原因の再試行は環境を変えない限り意味がないため、ここで止める。
- 共有環境の負荷と GPU 不在により、100個シーンの input-to-render median が実行ごとに66–601msまで動いた。renderer 自体は median 4.0msなので、実GPU機での判断は未検証として残す。

## 次に mi が判断しやすい材料

- MVP の核機能と自動検証はそろった。次の人間評価では、機能追加より先に「初見で export ボタンに辿り着けるか」「低分割プリミティブの見た目を許容するか」を見るべき。
- 配布を進めるなら、Windows/macOS 実機または CI runner での起動確認と、署名/アイコン/インストーラ方針が必要。

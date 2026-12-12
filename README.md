# atcoder-novisteps-grade-display

[English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

<!-- Add the Greasy Fork installation badge after publication. -->
<!-- Add current-version screenshots here: screenshots/overview1.png and screenshots/overview2.png. -->

[AtCoder](https://atcoder.jp/) のページに [AtCoder NoviSteps](https://atcoder-novisteps.vercel.app/) のグレードを表示するユーザースクリプトです。

## Description

- 問題名の横や、個別問題ページの制限時間欄にグレードを表示します。問題一覧・提出一覧・解説・対応する問題選択メニューでも確認できます。
- グレードがない問題には `−`、暫定グレードにはフラスコアイコンを表示します。
- ユーザー投票による相対評価（`--` / `-` / `±0` / `+` / `++`）を表示します。`±0` は投票があると確認できた問題のみ表示します。
- グレードをクリックすると難易度投票・挑戦状況のメニューが開きます。投票後は分布グラフを確認できます。
- 個別問題ページから直接挑戦状況を確認・更新できます。

## Install

1. [Tampermonkey](https://www.tampermonkey.net/) をインストールします。
2. [`atcoder-novisteps-grade-display.user.js`](./atcoder-novisteps-grade-display.user.js) をユーザースクリプトマネージャーに登録します。

<!-- Greasy Fork公開後、手順2を配布ページへのリンクに差し替えてください。 -->

## Settings

[基本設定 - AtCoder](https://atcoder.jp/settings) の `atcoder-novisteps-grade-display` から、暫定グレード・相対評価・±0・投票・挑戦状況の表示を設定できます。変更は自動保存されます。

### ネタバレ防止機能

ネタバレ防止をONにすると、ページ上部の **Show NoviSteps Grade** ボタンを押すまでグレードが表示されません。コンテスト終了前は設定にかかわらず表示しません（常設コンテストを除く）。

<!-- Add screenshots/settings.png and screenshots/spoiler.png here when available. -->

## Note

グレードの閲覧にはログイン不要です。投票や挑戦状況の確認・更新にはNoviStepsへのログインが必要です。難易度投票にはNoviSteps上でのAtCoderアカウント認証も必要です。

更新時はNoviStepsのタブが一時的にバックグラウンドで開きます。グレードデータは通常24時間キャッシュされます。設定画面から手動取得することもできます。

本スクリプトはAtCoderおよびAtCoder NoviStepsの非公式ツールです。サイトの仕様変更や他の拡張機能との競合によって動作しない場合があります。

## Acknowledgements

- [AtCoder NoviSteps](https://github.com/AtCoder-NoviSteps/AtCoderNoviSteps) — グレード・投票・挑戦状況の提供元
- [atcoder-difficulty-display](https://github.com/hotarunw/atcoder-difficulty-display) — 表示・設定UI・ネタバレ防止の参考

## License

MIT（スクリプトのライセンス表記）

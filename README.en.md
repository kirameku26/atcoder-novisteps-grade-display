# atcoder-novisteps-grade-display

[日本語](README.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

<!-- Add the Greasy Fork installation badge after publication. -->
![Task list](./screenshots/overview1.png)

![Problem page and vote menu (after voting)](./screenshots/overview2.png)

A userscript that displays [AtCoder NoviSteps](https://atcoder-novisteps.vercel.app/) grades on [AtCoder](https://atcoder.jp/).

## Description

- Displays grades next to problem names and in the time/memory limit section. Supports task lists, submissions, editorials, and supported task-selection menus.
- Shows `−` for tasks without a grade and a flask icon for provisional grades.
- Displays relative community evaluations (`--` / `-` / `±0` / `+` / `++`). The `±0` badge is shown only when votes are known to exist.
- Click a grade to open the difficulty voting and progress menu. The vote distribution becomes available after voting.
- View and update your progress directly on individual problem pages.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Add [`atcoder-novisteps-grade-display.user.js`](./atcoder-novisteps-grade-display.user.js) to your userscript manager.

<!-- Replace step 2 with the Greasy Fork installation link after publication. -->

## Settings

Open [AtCoder settings](https://atcoder.jp/settings) and find `atcoder-novisteps-grade-display` to configure provisional grades, relative evaluations, ±0, voting, and progress. Changes are saved automatically.

![Settings](./screenshots/settings.png)

### Spoiler protection

Enable spoiler protection to hide grades until you click **Show NoviSteps Grade**. Grades are hidden before a contest ends regardless of this setting (except permanent contests).

![Spoiler protection reveal button](./screenshots/spoiler.png)

## Note

No login is required to view public grades. Voting and personal progress features require a NoviSteps login. Voting also requires AtCoder account verification on NoviSteps.

Updates temporarily open a NoviSteps background tab. Grade data is normally cached for 24 hours and can also be refreshed manually in settings.

This is an unofficial tool, not affiliated with AtCoder or AtCoder NoviSteps. Changes to either website or conflicts with other extensions may affect functionality.

## Acknowledgements

- [AtCoder NoviSteps](https://github.com/AtCoder-NoviSteps/AtCoderNoviSteps) — grade, voting, and progress data
- [atcoder-difficulty-display](https://github.com/hotarunw/atcoder-difficulty-display) — inspiration for display, settings, and spoiler protection

## License

MIT (as declared in the script metadata).

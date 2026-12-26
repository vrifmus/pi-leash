# Changelog

## [0.5.0] - 2026-12-26

### Changed

- Переименование pi-rules → pi-leash: имя пакета, репозиторий, файл конфига
  `pi-leash.json`, сообщения gate/privacy.
- Проектовый путь конфига: `<cwd>/.pi/agent/extensions/pi-leash.json`
  (раньше `<cwd>/.pi/extensions/pi-rules.json`).

## [0.4.1] - 2026-12-26

### Fixed

- privacy: каталог репозитория для `git diff --cached` теперь берётся из самой команды
  (`git -C <dir>`, префикс `cd <dir>`, cwd bash-инструмента, затем process cwd), а не из
  process cwd Pi. Раньше при запуске Pi вне репозитория diff был пустым и скан молча
  пропускал приватные данные в staged-файлах.
- privacy: `git -C <dir> commit` теперь сканируется — старый regex `\bgit\s+commit\b`
  не совпадал с командой, где между `git` и `commit` стоит `-C`.

## [0.4.0] - 2026-12-26

### Changed

- gate: фразовое согласие заменено меню подтверждения внутри `tool_call`
  (`ctx.ui.select`): «Разрешить» (разово), «Добавить в allow-лист…» → «Для проекта» /
  «Глобально», «Запретить». Состояние согласия больше не живёт между agent-run'ами.
- gate: regex affirmative-слов стал кириллическим (`(?![A-Za-zА-Яа-яЁё0-9_])` вместо `\b`,
  который в JS считает word-символами только ASCII).
- config: проектный allow-list (`<cwd>/.pi/agent/extensions/pi-leash.json`) сливается с
  глобальным; кэш конфига по mtime обоих файлов.
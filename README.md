# Три на полке · Three on a Shelf

Уютная головоломка про маленькую лавку. Перетаскивайте товары или выбирайте их тапом и указывайте пустой слот. Тройка одинаковых товаров убирается, а пустая полка открывает следующий ряд. Кампания состоит из трёх глав и 18 уровней. Undo и перезапуск бесплатны.

## Запуск и выпуск

Требуются Node.js 22+ и Python 3 для проверки релиза.

```sh
npm ci
npm run dev
npm run verify
npx playwright install --with-deps
npm run test:e2e
npm run release
```

Phaser 4.2.1 рисует весь интерфейс в Canvas с логическим размером 480×800. Сборка запускает `npm run assets` для генерации PNG. Локализованные логотипы WebP и их резервные PNG хранятся в `public/assets/`. Латиница и кириллица Nunito поставляются локально вместе с лицензией SIL OFL.

Локальный архив `yandex-upload-ready.zip` и одноимённый артефакт CI содержат `index.html` в корне. Любой из этих ZIP можно загрузить в консоль Яндекс Игр. Артефакт `shelf-sort-studio-standalone` предназначен для размещения без Яндекс SDK. Сохранения локальные и привязаны к origin.

Для сайта выберите **Settings → Pages → Build and deployment → Source → GitHub Actions**. Публикация запускается при push в `dev`. Адрес проекта после первого успешного деплоя — https://whil3true.github.io/shelf_sort_studio/.

- [Решения доноров](docs/ARCHITECTURE_REUSE.md)
- [Исследование Goods Sort](docs/GOODS_SORT_RESEARCH.md)
- [Границы переиспользуемых модулей](docs/REUSABLE_FOUNDATION.md)
- [Подключение аудио](docs/AUDIO_INTEGRATION.md)
- [Проверка на Android](docs/ANDROID_QA.md)

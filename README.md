# LP Songteksten

Maak een foto van de hoes, scan de streepjescode of zoek op naam of catalogusnummer, en lees de songteksten van alle nummers.

- **Testversie in de browser (ook voor iPhone):** https://egon1980.github.io/lp-songteksten/
  Op iPhone: open in Safari → Deel → *Zet op beginscherm*.
- **Android-app:** open [Releases](../../releases/latest) op de telefoon en download `LP-Songteksten.apk`.

## Hoe het werkt
- `web/` – de app zelf (HTML/CSS/JS). Albums en tracklijsten komen van [MusicBrainz](https://musicbrainz.org),
  hoezen van het [Cover Art Archive](https://coverartarchive.org), songteksten van [LRCLIB](https://lrclib.net).
  Tekst op de hoes wordt op het toestel zelf gelezen met [Tesseract.js](https://tesseract.projectnaptha.com/).
- `android/` – een klein Android-omhulsel dat de web-app toont en de camera doorgeeft.
- `.github/workflows/build.yml` – bouwt bij elke wijziging automatisch de APK en zet de testversie online.

Voor persoonlijk gebruik.

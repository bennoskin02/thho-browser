# THHO Browser

Privat surfen ohne Google. Ein Desktop-Browser für Windows 10 und 11 mit eingebautem Tracker- und Werbeblocker und kostenlosem VPN über Tor.

**Download:** [thho.win](https://thho.win) oder unter [Releases](../../releases/latest).

![THHO Browser](website/img/web.png)

## Funktionen

- Tracker- und Werbeblocker (Ghostery-Filterlisten); ganze Seiten werden nie gesperrt
- VPN über das Tor-Netzwerk, Land wählbar oder zufällig
- Keine Google-Dienste, keine Telemetrie, Suche über DuckDuckGo
- Tabs, Verlauf (durchsuchen und löschen), Startseite mit den meistbesuchten Seiten
- Tabs merken: offene Tabs bleiben nach dem Schließen erhalten (Einstellung)
- Suchvorschläge in der Adressleiste (über DuckDuckGo)
- Werkzeuge-Panel (Menü): legale Entwickler-/Sicherheits-Tools – Base64, URL, Hash, JWT, Header, Cookies, Quelltext, User-Agent
- Konto zum Anmelden auf mehreren PCs; Einstellungen und Tabs werden synchronisiert
- Dunkles Design, abgerundetes Fenster mit drei Punkten oben links

Das Konto läuft über einen kleinen Cloudflare-Worker unter `api/` (Daten in Cloudflare KV, Passwörter nur als PBKDF2-Hash).

## Selbst bauen

Voraussetzung: Node.js 20 oder neuer, Windows.

```powershell
npm install
npm run get-tor   # lädt das Tor Expert Bundle von torproject.org und prüft die Prüfsumme
npm start         # Browser starten
npm run build     # Installer bauen (landet in dist/)
```

Hinweis: Liegt der Ordner unter einem sehr langen Pfad, bricht der Installer-Bau ab. Dann den Ordner an einen kurzen Pfad legen (z. B. `C:\thho-browser`).

## Aufbau

| Datei | Inhalt |
| --- | --- |
| `src/main.js` | Hauptprozess: Fenster, Werbeblocker, Tor/VPN, Verlauf, Konten |
| `src/renderer.js` | Oberfläche: Tabs, Adressleiste, VPN-Auswahl, Verlauf, Konto |
| `src/newtab.html` | Startseite |
| `scripts/get-tor.js` | Lädt und prüft Tor |
| `website/` | Download-Seite für thho.win |

## Hinweise

- Basiert auf Electron (Chromium-Engine), aber ohne Google-Dienste und mit abgeschalteten Hintergrunddiensten.
- Tor ist eine Marke des Tor Project. Der THHO Browser ist kein Produkt des Tor Project.

## Lizenz

MIT

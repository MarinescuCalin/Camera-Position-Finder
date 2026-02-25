# Optimal Surveillance

Aplicatie desktop cross-platform (macOS, Windows, Linux) pentru optimizarea plasarii camerelor de supraveghere si verificarea acoperirii.

## Cerinte

- Node.js 18+ si npm

## Instalare si rulare

```bash
npm install
npm run dev            # deschide interfata in Electron + Vite
```

## Build si pachete instalabile

```bash
npm run build          # doar build-ul UI
npm run package        # genereaza pachete pentru toate platformele disponibile (release/)
```

## Functionalitati principale

- **Mod automat**: incarcare multipla de blueprint-uri, selectie model camera, calcul cu numar minim de camere sau cu numar fix (maximizare acoperire) printr-un algoritm greedy pe grila.
- **Mod manual**: drag & drop camere pe blueprint, ajustare orientare, afisare live a campului vizual si procentului de acoperire.
- Design modern, cu overlay vizual pentru aria camerei (verde) si pozitii/legenda.

## Structura

- `electron/`: procesele principale Electron si preload.
- `src/`: aplicatia React (UI, optimizator, tipuri).
- `build/renderer`: output Vite (generat la build).
- `release/`: pachete create de electron-builder (generat).

## Note

- Blueprint-urile acceptate: PNG/JPG/WEBP. Pentru rezultate precise, foloseste imagini la scara.
- Icon-urile pot fi adaugate in `buildResources/` pentru branding final.

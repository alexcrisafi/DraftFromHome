# Provare il prototipo in locale

Stato all'8 novembre 2026, mattina. Tutto gira sul Mac, con i servizi finti (Discord, CubeCobra, Scryfall).

## Avvio

```
npm install
npm run dev
```

Apri `http://localhost:5173`. `npm run dev` crea da solo il database locale.

## Un draft con 3 giocatori

Servono 3 utenti. Il modo più semplice: 3 finestre in incognito diverse (o 3 browser), una per utente.

1. **Finestra 1 (admin).** In home usa «Entra come (dev)» con un nome, per esempio `alex`.
2. «Crea gruppo», poi «Crea link d'invito» e «Copia link».
3. **Finestre 2 e 3.** Entra come `marco` e `luca`, apri il link d'invito, «Unisciti al gruppo».
4. **Finestra 1.** Nel gruppo: «Nuovo draft».
   - Link del cubo: `https://cubecobra.com/cube/list/fixturecube` (il cubo finto da 540 carte), poi «Importa».
   - Aspetta la fine dell'import: «539 carte trovate» (l'import va a lotti di 75 carte).
   - Configurazione: Giocatori 3, Formato «Pick 2», Carte per pacchetto 14 (3 pacchetti · 42 carte a testa).
   - Un draft completo ora è più lungo: 21 pick a testa (7 per pacchetto, 2 carte alla volta). Le carte a testa vanno da 42 a 50 (D-048).
   - «Apri iscrizioni».
5. **Tutte e 3 le finestre.** Nella pagina del draft: «Partecipa».
6. **Finestra 1.** «Avvia draft».
7. Ognuno vede il tavolo. Chi ha la sedia accesa tocca «Scegli le carte», sceglie, «Conferma».

Le altre finestre si aggiornano ogni 30 secondi, o subito quando torni sulla scheda.

## Cosa sapere

- **Immagini delle carte.** Con il cubo finto gli indirizzi delle immagini non esistono: vedi carte di testo (nome, costo, tipo). Con un cubo vero e i servizi reali vedresti le immagini di Scryfall (A-021).
- **Login Discord vero.** Non c'è ancora: in locale si entra con «Entra come (dev)».
- **Telefono.** Dal telefono sulla rete di casa il login di prova non funziona: i cookie richiedono HTTPS. Per il telefono serve il deploy (M9) o un tunnel HTTPS.
- **Notifiche Discord.** Non ancora: serve il collegamento del canale (M2-T4) e la tua prova manuale del webhook (`docs/spikes.md`).

## Test

- `npm run check`: controllo completo (tipi, lint, copertura, test unit e di integrazione).
- `npm run test:e2e`: test sul telefono simulato, compresi due draft completi con 3 utenti. Fallisce se `npm run dev` è già acceso: fermalo prima.

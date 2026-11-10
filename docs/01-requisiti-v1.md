# App Draft MTG asincrono – Requisiti v1

Documento online: https://claude.ai/artifact/7Hy8ASeM1wkWBgPJp9BxFu
Copia del 7 novembre 2026. In caso di differenze, vale il documento online.

## Obiettivo

Una web app per fare draft asincroni di Magic: The Gathering tra amici. L'app si usa facilmente da telefono. I pacchetti si aprono da remoto. Con le carte scelte, i giocatori costruiscono mazzi fisici per giocare dal vivo. Il funzionamento è come il draft di Magic Online o Arena, ma senza pressione sul tempo.

## Ambito della versione 1

- Solo cubi. I set sono fuori ambito.
- Il cubo si importa solo da un link CubeCobra.
- Un timer di 15 minuti sulla scelta, che parte quando il giocatore apre il pacchetto; allo zero l'app sceglie al suo posto (D-059). Finché non apre il pacchetto, l'app manda solo promemoria.
- Login e notifiche solo con Discord.
- Nessuna gestione dei giocatori che abbandonano.
- Un solo gruppo di amici. Il modello regge già più gruppi e più draft in contemporanea, per una distribuzione futura.
- Tutto su servizi gratuiti.

## Gruppi e ruoli

- L'app non ha un amministratore unico.
- Un gruppo è un gruppo di amici con un solo canale Discord.
- Qualsiasi utente può creare un gruppo. Chi lo crea ne è il proprietario e collega il canale; Discord decide su quali server e canali può farlo. Gli altri membri vedono il canale e lo aprono su Discord (D-055). Il canale si collega una volta, poi tutti i draft del gruppo lo usano.
- Ogni membro del gruppo può creare un draft quando vuole, senza limiti.
- Chi crea il draft ne è l'admin. Di solito è il proprietario del cubo.

## Configurazione del draft

Prima dell'avvio l'admin può sincronizzare il cubo da CubeCobra quante volte vuole. Dopo l'avvio il cubo resta bloccato. L'admin imposta questi parametri:

- Lista del cubo (link CubeCobra).
- Numero di giocatori: quelli che si iscrivono, da 2 a 8 (D-050). Non si sceglie.
- Numero di pacchetti per giocatore.
- Numero di carte per pacchetto.
- Numero di carte da scegliere per ogni pick (ad esempio pick 1 o pick 2).

Se il cubo non ha abbastanza carte per la configurazione, il draft non può partire. L'app mostra un errore.

L'ordine delle sedie è sempre casuale.

## Dati delle carte

- Dati e immagini delle carte dall'API pubblica di Scryfall.

## Flusso del draft

- Il draft è a turni.
- Il giocatore apre il pacchetto, sceglie una o due carte (secondo la configurazione) e passa il pacchetto.
- Quando tutti hanno fatto un pick, il canale riceve un messaggio per tutti (D-051).
- Se un giocatore non sceglie, l'app manda dei promemoria.

Un round inizia solo quando tutti i giocatori hanno finito il round precedente.

## Promemoria

- Un promemoria ogni 4 ore a chi deve scegliere.
- Mai un promemoria tra le 00:00 e le 08:00, nel fuso orario del partecipante. Un promemoria che cade in questa fascia parte alle 08:00.

## Accesso

- Ogni utente entra con il suo account Discord. L'app non ha password proprie.
- L'account Discord identifica il giocatore al tavolo e nelle notifiche del canale.

## Notifiche (Discord)

- Le notifiche vanno nel canale Discord del gruppo.
- I messaggi di inizio, pick e round menzionano tutti i giocatori; i promemoria solo chi è in ritardo (D-051).
- Tutti nel canale vedono a che punto è il draft.

## Interfaccia

### Vista del tavolo

- Un tavolo ovale con le sedie dei giocatori intorno. Sotto ogni sedia c'era il nome del giocatore (username); con D-089 il nome si vede in un fumetto toccando l'avatar.
- Sedia accesa: il giocatore deve ancora scegliere.
- Sedia spenta: il giocatore ha già scelto.
- Su ogni sedia: da quanto tempo il giocatore deve scegliere.
- Accanto a ogni sedia, i pacchetti che ha in coda, disegnati (D-063).

### Barra informazioni

- Una sola riga: il pick in corso (es. «Pick 5 di 15»); il pacchetto è al centro del tavolo (D-075). Direzione, carte prese e pacchetti in coda si vedono già sul tavolo e in «Le mie carte» (D-063).

### Schermata del pick

- La schermata si apre sulla vista d'insieme di tutte le carte del pacchetto (D-053).
- Toccando una carta la si seleziona; un secondo tocco sulla carta selezionata la mostra a tutto schermo, e da lì le carte si scorrono una alla volta (D-061).

## Fine del draft

- Ogni giocatore riceve la lista delle sue carte.
- L'amministratore (proprietario del cubo) riceve le liste di tutti i giocatori, per preparare i mazzi fisici se serve.

## Partite e risultati

- Abbinamenti: tutti contro tutti.
- Uno dei due giocatori inserisce il risultato. Dopo il primo inserimento, l'altro non può più inserirlo.
- Se i due inseriscono nello stesso momento, vale il risultato del giocatore di casa, cioè il primo nell'abbinamento.
- L'admin può sempre modificare un risultato.
- Un pulsante segna un match come «non giocato». Non è un pareggio e non conta nelle statistiche.

## Classifica

- 3 punti per la vittoria, 1 per il pareggio, 0 per la sconfitta.
- A parità di punti conta la percentuale di game vinte.
- Nella v1 la classifica è per singolo draft.

## Statistiche

- L'app conserva ogni draft concluso: i pick di ogni giocatore, i mazzi creati e i risultati delle partite.
- L'app mostra statistiche nel tempo su pick, mazzi e risultati.

## Permessi

- L'amministratore vede tutto.
- Ogni giocatore vede solo il proprio mazzo.
- Se l'amministratore gioca, durante il draft non vede i pick degli altri. Vede solo il risultato finale.

## Versioni successive

- Supporto ai set.
- Import del cubo da testo e da Archidekt.
- Timer configurabile sulla scelta.
- Regole del draft più flessibili.
- Gestione del torneo: svizzera o eliminazione diretta.
- Classifica generale nel tempo.
- Idea da valutare: draft senza server centrale.

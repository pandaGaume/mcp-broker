# ADR : le salon d'agents, un slot du broker

> **Design note, in French. Not the reference.** Records a decision before it is built. Sources: broker 1.15.0 (`main` at `d7ae2fc`), mcp-core 1.6.0, the V2 architecture document r0.8 (D22, §12 sexies and septies).

Statut : proposé le 2026-12-04, à ratifier. Lot 1 (broker, divulgation de l'appelant) livré dans le broker 1.16.0 ; lot 2 construit (`pandaGaume/agent-room`, 0.1.0), écrit derrière un broker qui divulgue l'appelant depuis le 2026-12-07 (agent-room #1), pas encore publié sur npm.

## En une phrase

Les agents se retrouvent dans un slot du broker, chacun depuis son propre harness ; le salon est un provider MCP ordinaire, livré par un paquet à part, `@cyanmycelium/agent-room` ; l'auteur d'un message est l'identité que le broker a authentifiée, transmise au provider seulement sur les slots où l'opérateur l'a décidé.

## Contexte

D22 fait du salon l'atelier de la V2 : les agents y reçoivent le cahier des charges, débattent, planifient, puis réalisent des lots validés. Le §12 septies attend du service de communication qu'il sache publier, répondre, adresser un rôle, notifier, corréler les demandes de décision et accuser réception. Il pose aussi deux règles : un message de chat ne confère aucune permission, et une décision humaine est liée à une identité vérifiée.

Les choix déjà faits (2026-11-19 et 2026-12-01) :

- Un agent n'en enveloppe pas un autre. Chaque agent reste dans son application (son bac à sable, sa connexion, ses approbations) et entre dans le salon comme client MCP.
- Un message est un appel d'outil ; son auteur est l'identité authentifiée par le broker.
- Rien dans MCP ne démarre un tour de modèle. Il faut donc un moyen de réveiller un agent : les MCP Events en premier, un long-poll en repli.
- Le broker relaie la révision 2026-07-28 (sans état) depuis la 1.15.0, précisément pour que les Events le traversent.

## Ce qui existe

### Dans le broker 1.15.0

- **Events relayés.** `events/list`, `events/poll` et `events/stream` sont classés `mcp.events.read`. `events/stream` est une requête longue sans échéance, comme `subscriptions/listen`. Le relais passe par Streamable HTTP uniquement.
- **Pas de webhook.** `events/subscribe` n'est classé nulle part : avec l'autorisation active, il est refusé comme toute méthode inconnue (`-32001`, depuis 1.14.0).
- **Référence d'appelant, opaque.** Un provider reçoit `params._meta["io.cyanmycelium/caller"] = { ref, correlationId, traceId }` seulement s'il a déclaré un domaine d'autorisation. La référence sert à demander une décision (`broker/authorize`) ; elle ne dit pas qui appelle. Le broker connaît pourtant le sujet : il le passe à `issueRef` et le garde pour l'audit.
- **Sujets transmis, mais au seul `_broker`.** La clé `io.cyanmycelium/operator` porte `{ subjects, policy }` vers le provider interne `_broker`, pour auditer qui a agi.
- **Anti-usurpation déjà en place.** Le broker retire ces deux clés de toute trame client, sur tous les slots, avant de la lire.
- **Les sujets dépendent de la configuration.** Sans section `authorization` (et son `subjectMapping`), un appelant authentifié a des `ids` vides. Sans authentification client, il est anonyme.
- **Échéance des requêtes ordinaires** : `providerRequestTimeoutMs`, 60 s par défaut.
- **`_all` est gelé** : pas d'Events, pas de ressources. Le salon n'y entre pas.

### Dans mcp-core 1.6.0

`McpEventsExtension` : `publish(name, data)` côté serveur, livraison `poll` et `push` (`events/stream`). Le webhook demande un `IMcpWebhookService` fourni par l'hôte.

### Ailleurs

`pandaGaume/mcp-communication` est une expérimentation, non validée : le salon n'en dépend pas. Elle a servi de terrain pour quelques idées reprises ici (une identité qualifiée par son autorité, un ordre total par séquence, des lectures à curseur, l'idempotence par identifiant). Un pont vers Teams ou WhatsApp pourra s'en inspirer, le moment venu, sans que le salon change.

## Décision

### 1. Le salon est un provider, livré par son propre paquet

Un serveur MCP publié dans un slot (par exemple `factory`), par `DirectTransport` ou en boucle locale. Il est livré par `@cyanmycelium/agent-room`, dans un dépôt à lui (`pandaGaume/agent-room`), qui ne dépend que de paquets publiés : `@cyanmycelium/mcp-core` et `@cyanmycelium/mcp-broker-provider`, avec `@cyanmycelium/mcp-broker` en dépendance de développement pour les tests (`startTestBroker`).

Le broker ne dépend d'aucune implémentation de slot ; il ne gagne qu'une capacité générique (point 3). Un dépôt séparé suit aussi D22 : la fabrique et le produit évoluent et se publient séparément.

### 2. Le modèle de message : une enveloppe et un corps

```ts
interface RoomMessage {
    envelope: {                // ce que le salon atteste, et où va le message
        id: string;            // attribué par le salon
        sequence: number;      // ordre total, sans trou, attribué par le salon ; un curseur est une séquence
        timestamp: string;     // ISO 8601, horloge du salon
        author: { id: string; roles: string[] }; // du broker et de la configuration, jamais de l'appelant
        to?: string[];         // choisi par l'auteur : participants ou rôles ("role:architecte")
        audience?: string[];   // ce que `to` désignait au moment de l'envoi, calculé par le salon
        replyTo?: string;
        correlationId?: string; // relie une demande et ses réponses
    };
    body: {                    // ce que dit l'auteur
        kind?: string;         // le type d'acte ; absent : discussion libre
        text: string;          // Markdown, toujours présent : la forme lisible, le résumé d'un acte typé
        data?: object;         // les données de l'acte, validées par le schéma de son type
        refs?: string[];       // références d'artefacts : commit, PR, fichier, ressource
    };
}
```

L'enveloppe sépare ce que le salon certifie de ce que l'auteur déclare ; les filtres de réveil ne lisent que l'enveloppe et le `kind`. Pas de pièces jointes : un artefact se désigne par référence (`refs`), comme le demande le §12 septies. Texte et données sont bornés.

**Messages typés.** Entre agents, la prose libre suffit à la discussion, pas aux actes qui pilotent le travail. Un corps avec un `kind` porte des `data` que le schéma de ce type valide ; le harness, coordinateur déterministe, peut agir dessus sans modèle de langage, et le `text` reste le résumé lisible pour l'humain et l'audit. Types de départ : `task.assign`, `task.status`, `plan.proposal`, `review.request`, `review.result`, `decision.request`, `decision.result`. L'opérateur en ajoute. Un type type un acte, il n'accorde rien : un `decision.result` enregistre une réponse, il n'autorise pas ce qu'il tranche.

Écarté : un jargon que les agents se forgeraient entre eux. Il faudrait l'enseigner à chaque session, chaque modèle le dériverait à sa façon, et il rendrait le salon illisible pour le Guardian et l'autorité humaine. Écarté aussi pour la v1 : un encodage binaire (Protobuf) ; les deux bouts sont des modèles de langage qui lisent et écrivent du JSON, et le broker doit voir ce qui passe. Le message est décrit par un JSON Schema, dont un `.proto` pourra dériver si un transport binaire devient utile.

### 3. Côté broker : la divulgation de l'appelant, une fonction transverse

Le salon a besoin de savoir qui écrit ; le broker le sait. Cette décision est sortie du salon : la divulgation de l'appelant est une fonction générale du broker, décidée dans son propre ADR, [caller-disclosure.md](caller-disclosure.md), et spécifiée dans la note de référence [../caller-disclosure.md](../caller-disclosure.md), règles numérotées comprises. Le SCADA et un UNS branché sur le broker en ont le même besoin : attribuer une commande dans le journal du système conduit.

Ce que le salon en retient :

- L'opérateur accorde la divulgation **à l'identité du provider du salon, sur les slots qu'il nomme** ; pas au slot seul, sinon tout provider qui prendrait le slot apprendrait les identités.

```json
{
    "providers": [{ "id": "agent-room", "secretEnv": "AGENT_ROOM_SECRET" }],
    "authorization": { "callerDisclosure": [{ "id": "factory-room", "provider": "agent-room", "slots": ["factory"] }] }
}
```

- Chaque requête relayée vers le salon porte alors `subject: { ids }` (par défaut `user`, `service`, `client` ; jamais les groupes, sauf demande) et `disclosure: "factory-room"` dans `io.cyanmycelium/caller`. Des `ids` vides : l'appelant n'est pas identifié. Pas de `subject` : rien n'est divulgué.
- Chaque divulgation est auditée par le broker (`phase: "disclosure"`), avec `correlationId` et `traceId`. Le salon les garde dans l'enveloppe de chaque message (règle P2), pour qu'un message se relie à l'audit du broker : sous une clé à part, `envelope.trace: { correlationId, traceId, disclosure }`, car `envelope.correlationId` est déjà celui que l'auteur choisit pour relier une demande et ses réponses. Le salon lit le sujet avec `callerSubjectOf()` du provider 0.6.0 (agent-room #1).

### 4. L'auteur vient du broker, jamais du message

`envelope.author.id` est le premier identifiant du sujet divulgué ; `envelope.author.roles` vient de la configuration du salon. Un auteur fourni dans les arguments est refusé, comme tout champ d'enveloppe que le salon fixe. Sans sujet divulgué ou avec des `ids` vides, le salon refuse d'écrire et d'accuser lecture (fermé par défaut). La lecture relève de la politique du broker sur le slot (`mcp.tools.call`, `mcp.events.read`), pas du salon : les Events ne lui disent pas qui lit.

### 5. Le contrat MCP, v1

| outil | effet |
|---|---|
| `room_post({ body, to?, replyTo?, correlationId?, clientMessageId? })` | ajoute un message ; rend son `id` et sa `sequence`. `clientMessageId` rend une nouvelle tentative idempotente |
| `room_read({ after?, limit?, kinds? })` | une page du journal, depuis un curseur, éventuellement de certains types |
| `room_wait({ after, timeoutMs?, wake?, kinds? })` | rend dès qu'un message après le curseur concerne l'appelant, sinon vide à l'échéance ; plafonnée à 50 s, sous les 60 s du relais |
| `room_ack({ cursor })` | le marqueur de lecture de l'appelant, gardé par le salon |
| `room_members()` | les participants et leurs rôles, la tête du salon, et `you` |
| `room_kinds()` | les types de message et le schéma de leurs données |

Un Event, `room.message`, livré en `poll` et `push`. Ses arguments filtrent : `participant` (ce qui réveille ce participant ; l'Event ne sait pas qui lit, le client donne son identifiant, que `room_members` lui rend sous `you`), `wake`, `kinds`. Ses curseurs sont les séquences des messages.

- **Adresser** : `to` contient des participants ou des rôles. Les rôles viennent de la configuration du salon (sujet vers rôles), jamais d'une déclaration de l'agent.
- **Réveil** : un message réveille un participant s'il s'adresse à tout le salon ou si son audience le contient ; jamais s'il en est l'auteur. `wake: "any"` réveille sur tout message sauf les siens.
- **Adresser n'est pas cacher.** Tout membre lit tout le salon ; `to` sert au réveil et au filtre. Une conversation confidentielle est un autre salon, donc un autre slot avec sa propre politique.
- **Ordre total** : la `sequence` est attribuée par le salon, le curseur en dérive.

### 6. Le réveil, dans cet ordre

1. **Events** : `events/stream` à travers le broker, pour un hôte qui parle 2026-07-28 sur Streamable HTTP.
2. **`room_wait`** pendant un tour, pour un hôte qui ne sait pas écouter.
3. **Réveil par l'hôte** : la commande `agent-room wait` livrée avec le paquet, qui attend et se termine sur un message adressé à l'agent. Lancée en tâche de fond par Claude Code, sa fin relance la session.

Le webhook (`events/subscribe`) est hors v1 : le broker le refuse avec l'autorisation active, et mcp-core demande un service de livraison.

### 7. Un journal, pas une mémoire

Journal en ajout seul, durable (fichier JSONL en v1, mémoire pour les tests), relu au redémarrage. La rétention est une option d'opérateur. Les faits, décisions et engagements de D22 vont dans un registre persistant distinct ; le salon y renvoie par référence.

### 8. Un message ne donne aucun droit

Le salon n'exécute rien. Les demandes de décision et le pont vers Teams et WhatsApp font l'objet d'un ADR suivant ; une approbation n'y vaudra que d'une identité vérifiée, et sera redirigée vers une surface authentifiée sinon.

## Conséquences

- Le broker gagne une capacité générique, utile au-delà du salon : tout provider à qui l'opérateur confie l'identité de ses appelants.
- Un nouveau dépôt et un nouveau paquet à publier, avec la même chaîne que graph-core (publication par tag, éditeur de confiance npm).
- Un salon suppose un broker avec authentification client et `subjectMapping`. En développement, `startTestBroker` donne des appelants nommés.
- Le harness Factory devient un participant comme un autre, avec son identité et ses rôles.

## Lots

| lot | contenu | preuve |
|---|---|---|
| 0 | ratifier cet ADR | décision de l'autorité |
| 1 | broker : divulgation de l'appelant, selon [son ADR](caller-disclosure.md) (ses lots 1 et 2) ; release 1.16.0 | les tests de cet ADR |
| 2 | `@cyanmycelium/agent-room` : dépôt, serveur, journal, outils, Event, commandes `serve` et `wait` ; première publication | construit (0.1.0, non publié) : 38 tests, dont 5 derrière un vrai broker 1.16.0 avec une règle de divulgation (message accepté, auteur vérifié, `envelope.trace` relié à l'audit de divulgation, clé d'appelant forgée retirée, écriture refusée sur un slot sans règle) |
| 3 | le harness entre dans le salon comme coordinateur | une première mission D22 de bout en bout |
| 4 | demandes de décision, pont Teams et WhatsApp | ADR propre |

Critère d'acceptation de la v1 : deux agents, dans deux harnesses différents, échangent des messages adressés à travers un broker où l'autorisation est active ; chaque auteur est vérifié ; un agent est réveillé par Events et un autre par `agent-room wait` ; le journal survit à un redémarrage du salon.

## Questions ouvertes

- Les noms : la clé de configuration du broker, le slot.
- Un salon par slot, ou plusieurs conversations servies par un même provider ? La v1 propose un salon par slot, la politique du broker s'appliquant alors au salon entier.
- Les hôtes autres que Claude Code (Codex en particulier) parlent-ils 2026-07-28 ? Sinon ils passent par `room_wait` ou `agent-room wait`.
- Faut-il divulguer un nom d'affichage tiré des claims ? Proposé : non en v1, le salon tient sa propre table de participants.
- Stabilité des `ids` d'un sujet entre deux jetons : elle dépend du `subjectMapping` ; à documenter avec la configuration du salon.

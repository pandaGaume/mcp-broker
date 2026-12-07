# ADR : la divulgation de l'appelant, une fonction de traçabilité du broker

> **Design note, in French. Not the reference.** Records a decision before it is built. The reference, rules included, is [caller-disclosure.md](../caller-disclosure.md). Sources: broker 1.15.0 (`main` at `d7ae2fc`): `authority/broker.authority.ts`, `authorization/subject.mapper.ts`, `authorization/audit.ts`, `ws/ws.tunnel.ts`.

Statut : proposé le 2026-12-04, à ratifier. Lots 1 à 3 livrés (broker 1.16.0, provider 0.6.0, agent-room #1) ; lot 4 à faire. Remplace la décision 3 de l'[ADR du salon d'agents](agent-room.md), qui renvoie ici.

## En une phrase

Le broker dit à un provider qui l'appelle, seulement quand l'opérateur l'a décidé pour cette identité de provider et ce slot, et il audite chaque fois qu'il le dit : la chaîne de traçabilité, qui s'arrête aujourd'hui à la frontière du broker, va jusqu'au journal natif du provider.

## Contexte

### Ce que le broker sait, et ce qu'il garde pour lui

Le broker authentifie l'appelant (OAuth 2.1), le traduit en sujet (`subjectMapping` : `user:<sub>`, `group:<g>`, `client:<id>`, `service:<id>`), décide et audite. Le provider, lui, ne sait rien de l'appelant :

- un provider qui a déclaré un domaine d'autorisation reçoit `_meta["io.cyanmycelium/caller"] = { ref, correlationId, traceId }`. La référence sert à demander une décision (`broker/authorize`) ; elle est opaque, valable le temps de la requête, sur ce slot ;
- les sujets ne sortent du broker que vers `_broker`, par `io.cyanmycelium/operator`, pour auditer les gestes d'exploitation ;
- le broker retire ces deux clés de toute trame client, sur tous les slots : un client ne peut pas les forger.

### Où la chaîne se coupe

L'audit du broker enregistre la décision (`phase: "decision"`), puis le résultat que le provider rapporte (`phase: "result"`), avec `correlationId`, `traceId` et `decisionId`. Le journal natif du provider, celui que l'exploitation consulte et que la réglementation exige souvent, ne peut garder que le `decisionId`, et seulement s'il a déclaré un domaine. Pour savoir qui a agi, il faut joindre deux journaux, tenus par deux systèmes, dont l'un ne nomme personne.

### Qui en a besoin

- **Le SCADA, et un UNS branché sur le broker.** Une commande (ouvrir une vanne, changer une consigne) doit être attribuée dans le système conduit : la 21 CFR Part 11 (§11.10(e)) demande un journal d'audit qui enregistre les saisies et les actions de l'opérateur, l'IEC 62443-3-3 identifie l'utilisateur humain (SR 1.1) et rend les événements auditables (SR 2.8). Dans un UNS, MQTT ne porte pas l'identité de l'émetteur dans le message, et une commande Sparkplug (NCMD, DCMD) ne dit pas qui l'a donnée. Un provider MQTT/Sparkplug derrière le broker comble ce manque s'il apprend l'opérateur.
- **Le salon d'agents.** L'auteur d'un message est l'identité authentifiée ; sans elle, le salon refuse d'écrire.
- **Les providers à état par personne** : mémoire, notes, préférences, quotas internes, plusieurs organisations sur un même provider.
- **Les Events filtrés par lecteur** : un provider qui notifie « ce qui me concerne » filtre sur le vrai lecteur au lieu d'un argument que le client fournit.
- **Les API internes de confiance** publiées par mcp-open-api, qui attendent un utilisateur nommé (à la manière d'un `X-Forwarded-User`).

## Décision

### 1. Une fonction du broker, pas du salon

La divulgation de l'appelant appartient à la couche d'autorité du broker (couche 6). Elle est générale ; le salon en est un consommateur parmi d'autres. Rien de propre au salon n'entre dans le broker.

### 2. L'opérateur accorde, à une identité de provider, sur des slots nommés

Une règle de divulgation vit dans le fichier de sécurité, sous `authorization.callerDisclosure`. Elle nomme qui reçoit : une identité de provider (table `providers`, ou principal d'un provider en boucle locale), ou un upstream que l'opérateur a déclaré (`stdioUpstreams`, `mcpServers`, `mcpbBundles`), dont la déclaration vaut déjà confiance. Elle nomme les slots, par leur nom exact.

```json
{
    "providers": [{ "id": "agent-room", "secretEnv": "AGENT_ROOM_SECRET" }],
    "authorization": {
        "callerDisclosure": [
            { "id": "factory-room", "provider": "agent-room", "slots": ["factory"] },
            { "id": "plant-commands", "upstream": "sparkplug", "subjects": ["user", "client"] }
        ]
    }
}
```

Le broker ne divulgue que si **le provider qui tient le slot à cet instant** est celui que la règle nomme. Un autre provider identifié qui prend le slot (reprise sur perte de liveness, par exemple) n'apprend rien. Le broker compte ces refus et `broker_diagnose` les signale.

Écarté : une règle par slot seul (première version de l'ADR du salon). Quiconque tient le slot apprendrait les identités.

### 3. Ce qui est divulgué : des identifiants, triés par nature

Les `ids` du sujet après `subjectMapping`, filtrés par préfixe. Par défaut `user`, `service` et `client` : qui agit, et par quelle application. Les groupes (`group:`) seulement si la règle les liste : ils décrivent souvent l'organisation et les habilitations, et le provider en a rarement besoin. Jamais les claims bruts, jamais le jeton.

### 4. Où : dans la clé d'appelant existante

```json
"_meta": {
    "io.cyanmycelium/caller": {
        "ref": "c-7f...",
        "correlationId": "4b1d...",
        "traceId": "0af7651916cd43dd8448eb211c80319c",
        "subject": { "ids": ["user:alice", "client:claude-code"] },
        "disclosure": "factory-room"
    }
}
```

- `ref` reste réservé au provider qui a déclaré un domaine sur ce slot ; la divulgation ne crée pas de référence.
- `subject.ids` vide veut dire : le broker atteste que l'appelant n'est pas identifié. L'absence de `subject` veut dire : rien n'est divulgué (pas de règle, ou requête du broker lui-même).
- `disclosure` nomme la règle, pour que le journal natif cite la décision d'exploitation qui l'a permis.
- Toute requête qu'un client fait relayer vers ce slot la porte, `_all` compris (l'appelant de `_all` est l'appelant). Une requête que le broker émet pour lui-même ou pour plusieurs clients (rejeu de la poignée de main, `resources/subscribe` mutualisé, sonde de protocole, liste agrégée) n'en porte pas.

### 5. Chaque divulgation est auditée, toujours

Le broker écrit un événement `phase: "disclosure"` dans le flux d'audit des décisions et des résultats, pour chaque requête divulguée : règle, slot, provider, `subjectIds`, méthode, outil, `correlationId`, `traceId`, `policyVersion`. Le réglage `logAllowed` ne s'y applique pas : c'est le registre de qui a appris l'identité de qui, il ne se coupe pas.

La chaîne devient joignable de bout en bout : le journal natif du provider garde `subject.ids`, `correlationId` et `traceId` ; l'audit du broker garde les mêmes clés, avec la décision et le résultat ; la trace W3C relie les spans.

### 6. Divulguer n'est pas autoriser

La divulgation ne change aucune décision du broker. Le provider s'en sert pour attribuer, pour personnaliser, ou pour restreindre ce qu'il rend ; jamais pour accorder plus que le broker. Une décision sur un domaine gouverné passe par `broker/authorize`.

### 7. Ni délégation, ni jeton

Divulguer dit au provider qui appelle. Déléguer lui permettrait d'agir au nom de l'appelant auprès d'un tiers (échange de jeton, RFC 8693). C'est une autre fonction, un autre ADR ; mcp-open-api en sera le premier client. Le broker ne transmet toujours aucun jeton client (pas de passthrough).

### 8. Visible et vérifiable

- Les règles sont dans le fichier de sécurité : leur hachage entre dans `policyVersion`. Une règle invalide (identifiant en double, provider et upstream ensemble, upstream inconnu, slot vide, préfixe inconnu, champ inconnu) arrête le démarrage.
- `broker_info` et `broker://authority` listent les règles et leurs compteurs (divulgations, refus faute du bon provider, appelants anonymes).
- `broker_diagnose` signale : une règle dont le provider n'est jamais venu, un slot tenu par une autre identité, une divulgation sans authentification client (tous les appelants sont anonymes).
- Équivalents : `WsTunnelBuilder.withCallerDisclosure()`, option `callerDisclosure` de `startTestBroker`.

## Écartés

- **Divulguer partout.** Chaque provider apprendrait l'identité de chaque appelant : une fuite, pas une fonction.
- **Laisser le provider le déclarer.** Il s'accorderait lui-même le droit de savoir. La décision revient à l'opérateur, comme les slots protégés.
- **Accorder par slot seul.** Voir la décision 2.
- **Passer les claims, ou le jeton.** Données personnelles et détails d'IdP qui ne regardent pas le provider ; le jeton permettrait de rejouer.
- **Une requête `broker/caller/identify({ ref })`.** Un aller-retour par requête pour la même information, et une référence qui n'existe que pour les providers déclarants.
- **Auditer seulement si `logAllowed`.** La traçabilité dépendrait d'un réglage de volume.

## Conséquences

- La traçabilité devient une propriété de la plateforme, pas de chaque provider : un journal natif peut nommer l'auteur et citer la clé qui le relie à l'audit du broker.
- L'audit grossit d'un événement par requête divulguée, sur les seuls slots que l'opérateur a choisis.
- Un provider qui s'appuie sur la divulgation doit n'être joignable que par le broker : joignable directement, il croirait ce qu'un client écrit.
- La preuve reste dans l'audit du broker. Une attestation que le provider pourrait conserver seule (divulgation signée par le broker) est une suite possible, pas la v1.

## Lots

| lot | contenu | preuve |
|---|---|---|
| 0 | ratifier cet ADR et la note de référence | décision de l'autorité |
| 1 | broker : règles dans le fichier de sécurité, injection, événement d'audit, `broker_info`, `broker://authority`, `broker_diagnose`, `withCallerDisclosure()`, `startTestBroker`, guides ; release 1.16.0 | tests : identité nommée servie ; autre identité sur le slot refusée et comptée ; slot sans règle sans sujet ; groupes absents par défaut ; requête du broker sans sujet ; clé forgée retirée ; audit écrit même sans `logAllowed` ; règle invalide refusée au démarrage |
| 2 | `@cyanmycelium/mcp-broker-provider` : `callerSubjectOf(request?.meta)`, à côté de `callerReferenceOf()` ; release 0.6.0 | test unitaire et un provider réel |
| 3 | agent-room lit le sujet par l'aide du lot 2 ; son test derrière un vrai broker écrit | message accepté, auteur vérifié, audit de divulgation présent |
| 4 | .NET, Python et C exposent le sujet divulgué | un test par langage |

## Questions ouvertes

- Des motifs de slots (`rooms/*`) plutôt que des noms exacts, pour les salons créés à la demande ?
- Une divulgation signée, que le provider garde comme preuve sans l'audit du broker ?
- Faut-il un réglage d'échantillonnage pour les lectures très fréquentes (`room_wait`), ou l'audit complet reste-t-il la règle ?

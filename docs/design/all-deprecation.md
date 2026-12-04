# Décision : déprécier `_all`

> **Design note, in French. Not the reference.** Records a decision. For the behaviour that ships, read the "Reserved slots" section of [AGENTS.md](../../AGENTS.md#5-reserved-slots) and the broker's own guide (`broker_guide`).

Statut : décidé le 2026-12-04. Déprécié en 1.16.0.

## En une phrase

`_all`, l'agrégat des providers volontaires, est déprécié : la voie est un slot par entrée d'hôte, en Streamable HTTP ; `_all` continue de marcher en 1.x, sera désactivé par défaut en 2.0, puis retiré.

## Contexte

`_all` a été créé pour un problème précis : un hôte stdio lance le broker et envoie `initialize` aussitôt, avant qu'aucun provider n'existe. Jusqu'à la 1.13, un slot vide refusait `initialize` et l'hôte tenait le serveur pour mort ; `_all` existait toujours, c'était donc la seule cible sûre.

Ce problème a disparu :

- **1.14.0** : un slot sans provider répond lui-même à `initialize`, liste vide, puis annonce les outils (`notifications/tools/list_changed`) quand le provider arrive. Le slot direct est devenu la voie principale, et `_all` a été gelé : outils et prompts seulement, aucune extension (ressources, Skills, Apps UI, Events, Tasks).
- **Les hôtes parlent HTTP.** Claude Code, et tout hôte qui accepte une entrée `{ "type": "http" }`, pointent directement sur `/<slot>/mcp`, une entrée par slot, sans pont ni ordre de démarrage. Les hôtes qui ne savent lancer qu'une commande stdio sont en désuétude ; des adaptateurs génériques stdio vers HTTP existent, ce n'est pas au broker d'en maintenir un.

Ce que `_all` coûte encore :

- **La traçabilité.** Un intermédiaire relaie : les noms d'outils sont réécrits (`<slot>-<outil>`, tronqués, suffixés), l'audit voit deux slots, et la divulgation de l'appelant (1.16.0) doit distinguer les requêtes propres de `_all` de celles qu'il relaie.
- **Un cas à part partout** : filtrage par client, slots protégés, retrait des métadonnées d'appelant, Apps UI retirées, `-32601` sur les ressources.
- **Un agent voit moins** à travers `_all` qu'en direct, sans le savoir.

## Décision

1. **1.16.0 : déprécié, rien ne casse.**
   - La documentation, les guides et AGENTS.md présentent `_all` comme déprécié et ne le recommandent plus nulle part.
   - Le broker le dit : l'`initialize` de `_all` porte des `instructions` qui l'annoncent ; le premier client qui s'y adresse produit un avertissement dans le journal ; `broker_diagnose` signale `aggregate-deprecated` quand le pont stdio vise `_all` ou quand des clients s'y trouvent.
   - Le pont stdio (`MCP_BROKER_STDIO_PROVIDER`) vise un slot réel ; viser `_all` avertit au démarrage.
2. **2.0.0 : désactivé par défaut.** `_all` n'existe que si l'opérateur le réactive. Les opt-ins (`aggregate: true`) restent acceptés et sans effet tant qu'il est désactivé.
3. **Plus tard : retiré.** Avec lui, l'opt-in `aggregate` et le relais propre à l'agrégat.

## Migration

| aujourd'hui | demain |
|---|---|
| une entrée d'hôte sur `/_all/mcp` | une entrée `{ "type": "http", "url": "http://<host>/<slot>/mcp" }` par slot |
| `MCP_BROKER_STDIO_PROVIDER=_all` | `MCP_BROKER_STDIO_PROVIDER=<slot>` pour un slot ; pour plusieurs, un hôte HTTP, ou un adaptateur stdio vers HTTP générique par slot devant un broker lancé à part |
| suivre un ensemble de providers qui change | `_broker` : `providers_list`, et `resources/subscribe` sur `broker://providers` pour être prévenu qu'un slot apparaît |
| noms préfixés `<slot>-<outil>` | les noms d'origine, sur le slot du provider |

## Ce qui n'est pas déprécié

- `_broker`, l'introspection.
- stdio côté provider : `stdioUpstreams[]` et `.mcpb`, que le broker lance lui-même.
- Le pont stdio vers un slot réel.

## Écarté

- **Un pont stdio sans broker, livré avec le broker** (`mcp-broker bridge --url ...`), pour qu'un hôte stdio atteigne plusieurs slots. Le besoin est marginal (hôtes stdio en désuétude) et des adaptateurs génériques existent.
- **Retirer `_all` dès la 1.16.0.** Un changement cassant dans une version mineure.
- **Garder `_all` et y ajouter les extensions.** Ressources, Apps UI, Events et Tasks lient ce qu'ils servent au serveur qui les sert ; un agrégat mélange les origines (raison du gel en 1.14.0).

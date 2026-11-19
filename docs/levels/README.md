# Níveis

Guia de cada nível do jogo. Os ids e a rota principal vêm de [src/game/levels/constants.ts](../../src/game/levels/constants.ts); os elencos de entidades, de [src/game/levels/registry.ts](../../src/game/levels/registry.ts).

## Rota principal

```
Lobby ─▶ Level 0 ─▶ Level 1 ─▶ Level 2 ─▶ Level 3 ─▶ Level 4 ─▶ Level 5 ─▶ Level 6 ─▶ Level Fun ─▶ Level 37 ─┬▶ Level 79 ─▶ fim
                                                                                                             └▶ Level 94 ─▶ fim (alternativo)
```

Nomes exibidos no jogo: sempre **"Level {n} - {Nome}"**, com o número da wiki das Backrooms (`hud.loc.*`/`radar.title.*` em `src/i18n`): Level 0 - O Saguão, 1 - Zona Habitável, 2 - Pipe Dreams, 3 - Electrical Room, 4 - Abandoned Office, 5 - Terror Hotel, 6 - Lights Out, 7 & 8 - Talassofobia / Cavernas, Fun - A Festa, 37 - Poolrooms, 79 - Estação Espacial; secretos: G - O Pequeno Escritório, 94 - Motion.

Tanto o fim do Level 79 quanto o do Level 94 encerram a expedição (e param o cronômetro do ranking).

A sala avança **junta**: toda saída é um voto (veja "Saídas são votos" abaixo). Ao avançar, todos os mortos são revividos.

## Índice

| Nível | Id de rede | Acesso | Doc |
|---|---|---|---|
| Level 0 | `0` | Rota principal / lobby | [level-0.md](level-0.md) |
| Level 1 — Habitable Zone | `1` | Rota principal / lobby | [level-1.md](level-1.md) |
| Level 2 — Pipe Dreams | `2` | Rota principal / lobby | [level-2.md](level-2.md) |
| Level 3 — Electrical Room | `3` | Rota principal / lobby | [level-3-electrical-room.md](level-3-electrical-room.md) |
| Level 4 — Abandoned Office | `4` | Rota principal / lobby / saída do Level G | [level-4-abandoned-office.md](level-4-abandoned-office.md) |
| Level 37 — Poolrooms | `5` | Saída do Level Fun / lobby | [poolrooms.md](poolrooms.md) |
| Level 5 — Terror Hotel | `13` | Saída do Abandoned Office / lobby | [level-5-terror-hotel.md](level-5-terror-hotel.md) |
| Level 6 — Lights Out | `6` | Saída do Terror Hotel / lobby | [level-6-lights-out.md](level-6-lights-out.md) |
| Level 7 & 8 — Talassofobia / Cavernas | `14` | Saída do Lights Out / lobby (grupo dividido entre as duas metades) | [level-7-8.md](level-7-8.md) |
| Level G — The Small Office *(secreto)* | `7` | Passagem escondida no Level 4 / lobby | [level-g.md](level-g.md) |
| Level 94 — Motion *(final alternativo)* | `8` | Porta no patamar final das Poolrooms / rumo DESCONHECIDO no Level 79 / lobby | [level-94-motion.md](level-94-motion.md) |
| Level Fun | `9` | Saída do Level 7 & 8 / lobby | [level-fun.md](level-fun.md) |
| Lobby | `10` | Início de toda sala | [lobby.md](lobby.md) |
| Level 79 — Space Station | `12` | Saída das Poolrooms / lobby | [level-79-space-station.md](level-79-space-station.md) |

Entidades: [../entities.md](../entities.md).

## Numeração: ids de rede vs. ids de conteúdo

Existem **dois** conjuntos de números, e confundi-los é a armadilha mais comum:

- **Id de rede** (`LEVEL_*` em `constants.ts`): é o que trafega no protocolo, o que o servidor guarda em `room.level` e `PlayerState.level`.
- **Id de conteúdo**: o que `ProceduralMap` usa para gerar o mapa. [`contentLevelFor()`](../../src/game/levels/constants.ts) faz a tradução, porque a geração procedural antiga foi reaproveitada ao reformular os temas:

| Nível | Id de rede | Id de conteúdo |
|---|---|---|
| Electrical Room | 3 | 8 |
| Abandoned Office | 4 | 9 |
| Poolrooms | 5 | 7 |
| Lights Out | 6 | 3 |
| Level G | 7 | 4 |
| Level 94 — Motion | 8 | 94 |
| Level FUN | 9 | 11 |
| Level 79 | 12 | 12 |
| Terror Hotel | 13 | 13 |
| 0, 1, 2, Lobby | igual | igual |

Detalhes: o id `11` é pulado na rede porque é o id de **conteúdo** do Level FUN; por isso o Level 79 usa `12`, que é ao mesmo tempo id de rede e de conteúdo. Comentários mais antigos no código (e rótulos como "Level 6/7" em `ProceduralMap`) usam ids de conteúdo — ao ler `if (level === 7)` lá dentro, cheque em qual espaço de ids aquele código está.

## Níveis secretos e detours

Controlados pela opção de sala **Rotas secretas** (anfitrião, no lobby).

| Detour | Entrada | Saída |
|---|---|---|
| Level G | Passagem escondida no Abandoned Office | Segue ao Terror Hotel (o nível depois do Office) |
| Level 94 — Motion | Porta "SAÍDA" ao lado da porta da estação, no patamar do fim da parte 3 das Poolrooms (depois de abrir a comporta), ou os três consoles do Level 79 em DESCONHECIDO (todos a bordo) | Final alternativo da rota (volta ao lobby; conta no ranking) |

## Saídas são votos

Toda saída — a normal e as portas secretas — é um **voto** ([src/shared/route.ts](../../src/shared/route.ts)). Quem chega a uma saída espera ali, assistindo, até todos os vivos do nível escolherem uma. O grupo vai para a saída **mais votada**; em caso de **empate**, o servidor **sorteia** entre as empatadas. Assim o grupo nunca se divide entre níveis. O painel de espera mostra a contagem de votos. Os finais (Level 79 e Level 94) não são votados: sair por eles encerra a expedição de cada um.

## Anomalias, diretor e memória

Cada nível pode ganhar até duas **anomalias** sorteadas pelo seed da sala (avisadas ao chegar): um monstro que passa a caçar por outro sentido, entidades mais rápidas, sons que ecoam mais longe, sanidade que escorre mais rápido. Um **diretor de tensão** alterna calmaria, empurrões (um monstro distante aparece no caminho do grupo, sem ser visto) e respiros depois de perseguições longas. As entidades **aprendem** os hábitos do grupo (correr, agachar, lanterna, falar no rádio) e passam a perceber melhor o que vocês mais fazem. Veja [entities.md](../entities.md).

## Anatomia de um nível

Para criar ou alterar um nível, estes são os lugares que costumam ser tocados:

1. **Id**: [`levels/constants.ts`](../../src/game/levels/constants.ts) (e `contentLevelFor`, `MAIN_LEVELS`). O servidor ([server.ts](../../server.ts)) tem listas próprias de níveis privados/permitidos — atualize-as também.
2. **Mapa**: `gridSizeForLevel` e o método `carve*` correspondente em [ProceduralMap.ts](../../src/game/ProceduralMap.ts); níveis grandes têm layout/mundo em `levels/*Layout.ts` + `*World.ts`.
3. **Entidades**: entrada em `LEVEL_DEFS` (`static`, `timedSummon` ou `bespoke`).
4. **Lógica**: níveis com puzzle complexo têm um "diretor" ([funDirector.ts](../../src/game/levels/funDirector.ts), [spaceDirector.ts](../../src/game/levels/spaceDirector.ts)); os demais têm ramos em `GameEngine.ts`.
5. **Atmosfera**: `levelAtmosphere` em `GameEngine.ts` (fog, luz ambiente).
6. **Textos**: chaves em `src/i18n/*` (as três línguas).
7. **Seletor do lobby**: [LevelSelectorModal.tsx](../../src/components/LevelSelectorModal.tsx).

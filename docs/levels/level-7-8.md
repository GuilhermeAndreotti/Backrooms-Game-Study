# Level 7 & 8 — Talassofobia / Sistema de Cavernas

- **Id de rede:** `14` (conteúdo `14`; 7 e 8 já são do Level G e do Level 94) — **Grid:** 96×96
- **Rota principal:** [Lights Out](level-6-lights-out.md) → **7 & 8** → [Level Fun](level-fun.md)
- **Entidades:** `TINY`, `THING`, `WRANGLER`, `ARACHNID` ×5, `DEATHMOTH` ×2, `WRETCH`
- **Código:** [deepLayout.ts](../../src/game/levels/deepLayout.ts) (planta, compartilhada com o servidor), [deepWorld.ts](../../src/game/levels/deepWorld.ts) (geometria e partes móveis, construída por [deepOcean.ts](../../src/game/levels/deepOcean.ts) e [deepCaves.ts](../../src/game/levels/deepCaves.ts) com o kit de [deepKit.ts](../../src/game/levels/deepKit.ts)), [deepAtmosphere.ts](../../src/game/levels/deepAtmosphere.ts) (céu, luz e névoa), [deepDirector.ts](../../src/game/levels/deepDirector.ts) (lógica), [deepMobs.ts](../../src/game/mobs/deepMobs.ts) (monstros)

Os dois níveis da wiki jogados **ao mesmo tempo**, num nível só. A ligação é a da wiki: uma caverna subaquática na base da montanha sob a sala de entrada do Level 7 leva ao Level 8.

## A chegada: o grupo se divide

Ao descer a escada do Lights Out, o servidor divide o grupo alternadamente: metade chega à **sala de entrada do Level 7**, metade à **piscina de entrada do Level 8**. Sozinho, você começa no mar. Quem entra no meio da partida vai para a metade com menos gente.

## Metade A — Level 7, "Talassofobia"

- **A sala de entrada** (estante, mesinha, cadeira, abajur, carpete sob uma poça) fica no alto de uma coluna de concreto, 4,5 m acima de um oceano sem fim, sob um **céu claro de meio-dia** (sol alto, horizonte enevoado, vista longa). A porta abre para o vazio: atravessá-la é cair no mar.
- **A luz** vem do sol e some com a profundidade: turquesa clara logo abaixo da superfície, azul no Crepúsculo, azul-marinho escuro (mas não preto) na Meia-noite, quase preto no Abismo. O fundo e tudo o que está submerso recebem cáusticas perto da superfície e escurecem com a profundidade. A leste, um paredão submarino (a encosta da montanha) com o sifão escavado nele.
- **A escada de corda**: enrolada ao lado da porta. Alguém precisa baixá-la (`E`) para quem está na água poder voltar à sala.
- **Zonas** (profundidades da wiki, comprimidas):

| Zona | Profundidade | |
|---|---|---|
| Luz do dia | 0 a −5 m | vazia, clara, sol atravessando a água |
| Crepúsculo | −5 a −13 m | azul, fria, ossadas; território do **Tiny** |
| Meia-noite | −13 a −32 m | escura; território da **Coisa**; o sifão fica no fundo dela |
| Abismo | abaixo de −32 m | ficar 3 s aqui apaga você — e você acorda numa caverna do Level 8 |

- **Fôlego**: 55 s perto da superfície, gasto mais rápido quanto mais fundo (×1,3 no Crepúsculo, ×1,75 na Meia-noite, ×3 no Abismo). Sem ar, você acorda no último chão seco. A água gelada drena sanidade.
- **Ilhas** de rocha (uma com as ruínas do Fort Surrender) servem para respirar e descansar.
- **O anel de canos**: pilares e canos gigantes em volta de uma plataforma de pedra a −8 m, com um **alçapão** de madeira no chão — uma das saídas. Três **válvulas** nos pilares drenam a galeria da maré das cavernas. Bater num cano (`E`) faz um estrondo que atordoa o Tiny se ele estiver perto.

## Metade B — Level 8, "Sistema de Cavernas"

- **A luz**: a M.E.G. pendurou uma lanterna sob cada marcador da 9ª Estrada; fungos bioluminescentes brilham no pé das paredes, a Hyperspace Lane e os ninhos da Colmeia têm luz própria, e a Hollow Nest é o lugar mais iluminado. A névoa é quente e rala.
- **A lanterna rende ~80%** e a **bateria descarrega** em ~6 min de uso. A bancada da Hollow Nest recarrega.
- **A 9ª Estrada**: marcadores numerados no teto, alguns fora de ordem (pelo seed), da piscina de entrada até a porta no fim. Os *light guides* (orbes) flutuam ao longo dela — dois atraem para o piche.
- **Hollow Nest**: posto da M.E.G. — lugar seguro (nenhum monstro entra), bancada de recarga e o **rádio de campo**.
- **Hyperspace Lane**: o riacho brilhante; mariposas (Deathmoth) atraídas pela luz.
- **Ar ruim**: um bolsão lateral drena sanidade e fôlego.
- **Câmara dos Instrumentos**: rochas que soam como sinos, tambor, órgão e cordas.
- **Galeria da maré**: a água sobe e desce num ciclo de 70 s; na maré alta inunda até o teto (há uma bolha de ar no meio), na baixa dá para atravessar nadando. Drenada pelas válvulas do mar, fica seca de vez.
- **A Colmeia**: câmara enorme com pedras flutuantes e cinco ninhos de aranha.
- **Poços de piche**: as Mãos de Piche puxam quem pisa — 2,4 s dentro e você acorda na piscina de entrada.

## O que liga as duas metades

| Ação | Onde | Efeito |
|---|---|---|
| Abrir a comporta do sifão | roda no fundo da boca da caverna (mar, Meia-noite) **ou** roda ao lado da piscina (cavernas) | o mar e as cavernas ficam ligados |
| Girar as 3 válvulas | anel de canos (mar) | a galeria da maré das cavernas seca |
| Tocar um instrumento | Câmara dos Instrumentos (cavernas) | o som atravessa a montanha e atrai o Tiny para longe do anel de canos por 25 s |
| Ligar o rádio de campo | Hollow Nest (cavernas) | a voz por proximidade passa a funcionar entre as metades, chiando |
| Baixar a escada de corda | sala de entrada (mar) | quem está na água pode voltar à sala |

Tudo é estado da sala no servidor (`deep_action` / `deep_state`, validado por proximidade), reenviado a quem chega depois (`deep_sync`). Cada interligação tem um caminho solo mais lento: a comporta abre de qualquer lado, a galeria passa na maré baixa.

## Monstros

- **Tiny** (Luz do dia/Crepúsculo): caça pelo **som** perto de você. Não desce abaixo do Crepúsculo e não alcança quem está mais fundo. Estrondo perto dele = atordoado por 8 s.
- **A Coisa** (Meia-noite/Abismo): atraída pela **lanterna** de longe; no escuro só acha quem está colado nela. Segurar o facho no rosto dela de perto a faz recuar. Não sobe acima do Crepúsculo.
- Por isso a faixa entre Crepúsculo e Meia-noite é a mais segura do mar.
- **Wrangler**: serpente com rosto humano sorridente que **atravessa a rocha** entre as cavernas e sente passos (correr se ouve a 22 m; agachado, a 3,5 m). O chão treme quando ele está perto. Não entra na água nem na Hollow Nest.
- **Aranhas**: presas a 4 células do ninho; não nadam (a água é refúgio).

## Saídas (votadas)

As duas levam ao [Level Fun](level-fun.md) e contam como a mesma saída na votação:

- **O alçapão** no anel de canos (mar, −8 m, território do Tiny).
- **A porta no fim da 9ª Estrada** (cavernas, depois da Colmeia e do piche).

## Conquistas

- **Talassofobia** — chegar ao Level 7 & 8.
- **O Abismo Devolve** — ser levado pelo Abismo e acordar nas cavernas.

## Testes

- `npm run test:deep` — a planta é atravessável de ponta a ponta (spawns, objetivos, saídas; com/sem escada, comporta e maré).
- `npm run test:hotel:multiplayer` — inclui a rota Lights Out → 7 & 8 → Fun com o grupo dividido.

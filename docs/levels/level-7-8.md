# Level 7 & 8 — Talassofobia / Sistema de Cavernas

- **Id de rede:** `14` (conteúdo `14`; 7 e 8 já são do Level G e do Level 94) — **Grid:** 96×96
- **Rota principal:** [Lights Out](level-6-lights-out.md) → **7 & 8** → [Level Fun](level-fun.md)
- **Entidades:** `TINY` ×2, `THING`, `WRANGLER`, `ARACHNID` ×5, `DEATHMOTH` ×2, `WRETCH`
- **Código:** [deepLayout.ts](../../src/game/levels/deepLayout.ts) (planta, compartilhada com o servidor), [deepWorld.ts](../../src/game/levels/deepWorld.ts) (geometria e partes móveis, construída por [deepOcean.ts](../../src/game/levels/deepOcean.ts) e [deepCaves.ts](../../src/game/levels/deepCaves.ts) com o kit de [deepKit.ts](../../src/game/levels/deepKit.ts); a rocha das cavernas é uma malha orgânica gerada por marching cubes em [deepCaveMesh.ts](../../src/game/levels/deepCaveMesh.ts), e pedra/areia ganham detalhe procedural em [deepShaders.ts](../../src/game/levels/deepShaders.ts)), [deepAtmosphere.ts](../../src/game/levels/deepAtmosphere.ts) (céu, luz e névoa), [deepDirector.ts](../../src/game/levels/deepDirector.ts) (lógica), [deepMobs.ts](../../src/game/mobs/deepMobs.ts) (monstros)

Os dois níveis da wiki num nível só, jogados **em ordem: primeiro o 7, depois o 8**. A ligação é a da wiki: uma caverna subaquática na base da montanha sob a sala de entrada do Level 7 leva ao Level 8.

## O caminho obrigatório

Todo mundo chega à **sala de entrada do Level 7** (inclusive quem entra no meio da partida).

1. **As casas submersas** — nade até a rua afogada numa plataforma a sudoeste da sala (−11 m, Crepúsculo) e procure a **chave da comporta** em uma das seis casas (qual delas, depende do seed: procure o brilho dourado pelas portas). Um Tiny ronda a rua — dentro das casas ele não alcança você; a ilha pequena ao sul serve para respirar.
2. **A comporta** — leve a chave até o **cadeado** na boca do sifão, no fundo da montanha a leste (−28 m, Meia-noite, território da Coisa) e destranque a grade. A chave é do grupo: basta um achar.
3. **O sifão** — atravesse o túnel alagado até a piscina de entrada das cavernas.
4. **Os sinos** — na Hollow Nest, um **bilhete** da M.E.G. diz a ordem (pelo seed) de tocar as quatro rochas da **Câmara dos Instrumentos** (sinos, tambor, órgão, cordas; cada uma tem uma placa com o nome). Uma rocha fora de ordem desfaz a sequência.
5. **A porta** — tocadas na ordem, a porta no fim da 9ª Estrada se abre. Siga a estrada (galeria da maré, Colmeia, piche) e passe por ela: é a saída, votada, para o [Level Fun](level-fun.md).

O servidor valida cada passo (`deep_action`: `key` só na casa certa, `sump` só com a chave e no cadeado, `instrument` conta a sequência) e recusa o voto de saída antes de a porta abrir.

## Metade A — Level 7, "Talassofobia"

- **A sala de entrada** (estante, mesinha, cadeira, abajur, carpete sob uma poça) fica no alto de uma coluna de concreto, 4,5 m acima de um oceano sem fim, sob um **céu claro de meio-dia** (sol alto, horizonte enevoado, vista longa). A porta abre para o vazio: atravessá-la é cair no mar.
- **A luz** vem do sol e some com a profundidade: turquesa clara logo abaixo da superfície, azul no Crepúsculo, azul-marinho escuro (mas não preto) na Meia-noite, quase preto no Abismo. O fundo e tudo o que está submerso recebem cáusticas perto da superfície e escurecem com a profundidade. A leste, um paredão submarino (a encosta da montanha) com o sifão escavado nele.
- **A escada de corda**: enrolada ao lado da porta. Alguém precisa baixá-la (`E`) para quem está na água poder voltar à sala.
- **As casas submersas**: seis casas de um cômodo, frente a frente numa rua com postes e um carro tombado. Telhado baixo, uma porta, móveis caídos; em uma delas, a chave sobre a mesa.
- **Zonas** (profundidades da wiki, comprimidas):

| Zona | Profundidade | |
|---|---|---|
| Luz do dia | 0 a −5 m | vazia, clara, sol atravessando a água |
| Crepúsculo | −5 a −13 m | azul, fria, ossadas; território do **Tiny** |
| Meia-noite | −13 a −32 m | escura; território da **Coisa**; o sifão fica no fundo dela |
| Abismo | abaixo de −32 m | ficar 3 s aqui apaga você — antes da comporta abrir, você volta à superfície; depois, acorda numa caverna do Level 8 |

- **O visual**: fundo de areia ondulada em alta resolução, ilhas arredondadas (coroa de areia, praia, encosta de rocha), paredão de rocha irregular a leste, rochedos e algas que balançam com a correnteza no fundo mais raso (topo da montanha, plataforma das casas, anel de canos).
- **Fôlego**: 55 s perto da superfície, gasto mais rápido quanto mais fundo (×1,3 no Crepúsculo, ×1,75 na Meia-noite, ×3 no Abismo). Sem ar, você acorda no último chão seco. A água gelada drena sanidade.
- **Ilhas** de rocha (uma com as ruínas do Fort Surrender) servem para respirar e descansar.
- **O anel de canos** (opcional): pilares e canos gigantes em volta de uma plataforma de pedra a −8 m. Três **válvulas** nos pilares drenam a galeria da maré das cavernas. Bater num cano (`E`) faz um estrondo que atordoa o Tiny se ele estiver perto.

## Metade B — Level 8, "Sistema de Cavernas"

- **A luz**: a M.E.G. pendurou uma lanterna sob cada marcador da 9ª Estrada; fungos bioluminescentes brilham no pé das paredes, a Hyperspace Lane e os ninhos da Colmeia têm luz própria, e a Hollow Nest é o lugar mais iluminado. A névoa é quente e rala.
- **A lanterna rende ~80%** e a **bateria descarrega** em ~6 min de uso. A bancada da Hollow Nest recarrega.
- **A rocha**: uma superfície contínua e orgânica (túneis e domos, teto irregular com estalactites), não blocos; o chão continua plano onde se anda, com seixos e cascalho no pé das paredes.
- **A 9ª Estrada**: marcadores numerados no teto, alguns fora de ordem (pelo seed), da piscina de entrada até a porta no fim. Os *light guides* (orbes) flutuam ao longo dela — dois atraem para o piche.
- **Hollow Nest**: posto da M.E.G. — lugar seguro (nenhum monstro entra), bancada de recarga, o **rádio de campo** e o **bilhete** com a ordem dos sinos.
- **Hyperspace Lane**: o riacho brilhante; mariposas (Deathmoth) atraídas pela luz.
- **Ar ruim**: um bolsão lateral drena sanidade e fôlego.
- **Câmara dos Instrumentos**: rochas que soam como sinos, tambor, órgão e cordas, cada uma com sua placa. Tocadas na ordem do bilhete, abrem a porta no fim da 9ª Estrada.
- **Galeria da maré**: a água sobe e desce num ciclo de 70 s; na maré alta inunda até o teto (há uma bolha de ar no meio), na baixa dá para atravessar nadando. Drenada pelas válvulas do mar, fica seca de vez.
- **A Colmeia**: câmara enorme com pedras flutuantes e cinco ninhos de aranha.
- **Poços de piche**: as Mãos de Piche puxam quem pisa — 2,4 s dentro e você acorda na piscina de entrada.

## Estado compartilhado

| Ação | Onde | Efeito |
|---|---|---|
| Pegar a chave | a casa submersa certa (mar) | o grupo tem a chave |
| Destrancar a comporta | cadeado na boca do sifão (mar, Meia-noite) | o mar e as cavernas ficam ligados |
| Tocar as rochas na ordem | Câmara dos Instrumentos (cavernas) | abre a porta no fim da 9ª Estrada; cada toque também atrai o Tiny para longe do anel de canos por 25 s |
| Girar as 3 válvulas | anel de canos (mar) | a galeria da maré das cavernas seca (senão, atravesse na maré baixa) |
| Ligar o rádio de campo | Hollow Nest (cavernas) | a voz por proximidade passa a funcionar entre as metades, chiando |
| Baixar a escada de corda | sala de entrada (mar) | quem está na água pode voltar à sala |

Tudo é estado da sala no servidor (`deep_action` / `deep_state`, validado por proximidade), reenviado a quem chega depois (`deep_sync`).

## Monstros

- **Tiny** ×2 (Luz do dia/Crepúsculo; um no anel de canos, outro na rua das casas): caça pelo **som** perto de você. Não entra nas casas. Não desce abaixo do Crepúsculo e não alcança quem está mais fundo. Estrondo perto dele = atordoado por 8 s.
- **A Coisa** (Meia-noite/Abismo): atraída pela **lanterna** de longe; no escuro só acha quem está colado nela. Segurar o facho no rosto dela de perto a faz recuar. Não sobe acima do Crepúsculo.
- Por isso a faixa entre Crepúsculo e Meia-noite é a mais segura do mar.
- **Wrangler**: serpente com rosto humano sorridente que **atravessa a rocha** entre as cavernas e sente passos (correr se ouve a 22 m; agachado, a 3,5 m). O chão treme quando ele está perto. Não entra na água nem na Hollow Nest.
- **Aranhas**: presas a 4 células do ninho; não nadam (a água é refúgio).

## Saída (votada)

- **A porta no fim da 9ª Estrada** (cavernas, depois da Colmeia e do piche), aberta pelos sinos — leva ao [Level Fun](level-fun.md).

## Conquistas

- **Talassofobia** — chegar ao Level 7 & 8.
- **O Abismo Devolve** — ser levado pelo Abismo e acordar nas cavernas (depois de a comporta abrir).

## Testes

- `npm run test:deep` — a planta é atravessável de ponta a ponta e na ordem certa (casas, cadeado, cavernas só pela comporta, saída só pela porta; com/sem escada, comporta e maré); a casa da chave e a ordem dos sinos variam pelo seed.
- `npm run test:hotel:multiplayer` — inclui a rota Lights Out → 7 & 8 → Fun fazendo o caminho inteiro (chave, comporta, sinos fora de ordem e na ordem, porta) e a recusa da saída antes da hora.

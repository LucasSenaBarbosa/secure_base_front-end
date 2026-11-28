# SecureBase Frontend

Simulador web de uma casa inteligente com ESP32 e kit Keyestudio KS5009. A
interface modela sensores, motores, LCD, LEDs, alertas, ligações e lições em
tempo simulado. A autenticação e os dados de conta são tratados pela API
Python do SecureBase; o navegador não acessa o Supabase diretamente.

## Tecnologias e estrutura

- React, TypeScript e Vite. 
- Three.js e React Three Fiber para a cena 3D.
- Zustand para estado do simulador; ECharts para gráficos.
- `src/sim/`: domínio e estado do simulador, firmware, hardware, sensores,
  eventos e ligações; `src/sim/notifications.ts` guarda os avisos da casa
  exibidos no sino (`src/ui/Notifications.tsx`).
- `src/ui/`: telas e componentes de interface; `src/ui/session.ts` coordena o
  estado da sessão exibido pela interface.
- `src/three/`: cena 3D, componentes de renderização e integração dos modelos;
  `src/three/spotlight.ts` enquadra a câmera num módulo e calcula o destaque
  usado pelo tour.
- `src/auth/`: cliente HTTP da API, tipos de autenticação e utilitários de tema
  e armazenamento local.
- `src/optimization/`: tipos, estado (Zustand) e regras puras do laboratório
  de otimização de sensores; a página fica em `src/ui/Optimization.tsx` e a
  cena em `src/three/OptimizationScene.tsx`.
- `src/main.tsx`: ponto de entrada React; carrega tema e estilos globais e monta
  a aplicação.
- `public/`: imagens, modelos e outros recursos estáticos.
- `src/three/protoboardModel.ts`: monta a bancada da página Protoboard
  (placa de 830 pontos, ESP32 DevKit, módulos reais do kit e jumpers) a partir
  de `public/models/componentes_casa_premium_v02.glb`.

A estrutura separa responsabilidades por áreas do frontend: simulação,
apresentação, renderização 3D e comunicação com a API. A interface compõe essas
partes, enquanto o estado do simulador permanece separado da sessão e dos dados
de conta mantidos pela API. Essa organização ajuda a localizar e evoluir cada
área sem sugerir que sejam camadas do contrato HTTP ou que toda funcionalidade
esteja agrupada em uma única pasta.

## Configuração e execução

Requer Node.js 20 ou superior. No PowerShell, abra a pasta
`secure_base_front-end` — onde está o `package.json` — e instale as dependências:

```powershell
npm ci
```

Copie `.env.example` para `.env.local`:

```powershell
Copy-Item .env.example .env.local
```

O exemplo configura `VITE_API_BASE_URL=http://localhost:8000` para
desenvolvimento local. Em produção, configure a URL pública da API no ambiente
de build do provedor; o build falha se a variável estiver ausente ou apontar
para localhost. Valores `VITE_*` são incluídos no bundle do frontend; nunca
coloque chaves Supabase, segredos JWT ou outras credenciais nessas variáveis.

Inicie o servidor local:

```powershell
npm run dev
```

Abra `http://localhost:5173`. A simulação roda no navegador; para entrar na
aplicação e acessar suas telas, o cadastro, o login e a validação da sessão
dependem da API SecureBase em execução.

## Laboratório

A página **Laboratório** mostra a casa de madeira do kit (**V1**) ou a maquete
premium (**V2**) com o firmware rodando no navegador.

- **Dia**, **Tarde** e **Noite** mudam céu, luz e chão da cena; o período
  também entra na temperatura simulada da casa.
- **Rodar automações** executa em sequência, na casa aberta, cada automação do
  firmware 00 · Smart Home: presença acende a luz, cartão RFID autorizado e
  negado, senha Morse, campainha, chuva fechando a janela, calor ligando o
  ventilador, alarme de gás e comandos do app. Se outro firmware estiver
  gravado, o 00 é gravado antes. A câmera enquadra o módulo de cada passo e, na
  V2, liga o Raio-X para os que ficam dentro da casa; o painel mostra o passo
  atual, o que observar e a lista de passos. No fim (ou em **Parar**), ambiente
  e ajustes do app voltam ao que estavam. O roteiro fica em `src/sim/autodemo.ts`.
- **Ver Guia** abre um tour pelos componentes: a câmera enquadra cada módulo, um
  destaque o marca na cena e o cartão traz pino, peça e função. `←`/`→` navegam
  e `Esc` sai.

A página **Protoboard** monta a mesma ligação numa bancada em escala real: placa
de 830 pontos, ESP32 DevKit sobre a canaleta e os módulos do kit ligados por
jumpers aos pinos usados pelo firmware. Servos, ventilador, LED e LCD acompanham
o estado da simulação.

Em **Laboratório**, **Protoboard** e **Otimização**, a alça na divisa entre a
cena e o painel da direita minimiza o painel. A escolha fica salva no navegador
para cada página.

### Notificações

O sino no cabeçalho lista os avisos gerados pelo firmware: gás detectado e
dissipado, chuva, movimento, campainha, porta aberta por cartão ou senha, cartão
não autorizado e senha Morse errada. Avisos iguais repetidos em até 8 s viram um
só, e a lista guarda os 50 mais recentes. Abrir o sino marca tudo como lido. Se
você permitir as notificações do navegador (botão **Ativar** no sino), os alertas
de gás e de cartão não autorizado e o aviso de chuva aparecem também fora da
página.

## Laboratório de otimização

A página **Otimização** reutiliza a maquete 3D (`HouseV2`, com paredes
translúcidas) para planejar sensores com o algoritmo NSGA-II executado pela API.
Ela e a página **Rede** são exclusivas do perfil `master` (ADR 0011 do backend):
o menu as esconde para os demais perfis e a API responde `403`.

1. Escolha a residência. Sem layout salvo, a API devolve o layout-base da
   maquete, com orçamento e custos vazios.
2. Em **1 · Casa**, revise ambientes, pontos a vigiar e pontos de instalação
   (◆). Em **2 · Sensores e preços**, informe orçamento, preços, estoque e
   confiabilidade. Os campos vazios ficam destacados e aparecem como atalhos
   abaixo do botão principal; o sistema não supõe valores.
3. **Calcular e posicionar sensores** faz tudo em um clique: salva o layout se
   houver alterações, executa o NSGA-II, escolhe a opção **Equilibrada** (menor
   custo entre as que atingem o limiar de cobertura; se nenhuma atinge, a de
   maior cobertura) e coloca os sensores na maquete. O progresso aparece no
   botão.
4. Em **3 · Resultado**, o resumo diz em linguagem simples o que foi escolhido.
   **Quanto quer gastar?** percorre as opções calculadas e mostra na maquete a
   melhor que cabe no valor; **Usar esta opção** e **Salvar** guardam a escolha.
   Em **Sua configuração na maquete**, dê um nome e salve o posicionamento
   atual; as **Configurações salvas** podem ser reabertas ou removidas.
5. Para ajustar à mão, use **Posicionar**, **Mover** e **Remover** sobre os
   candidatos. Só os pontos em que a ferramenta tem efeito ficam destacados, a
   instrução aparece na cena, `Esc` cancela e **Desfazer** (`Ctrl+Z`) volta a
   última alteração.
6. **Avançado** (em **3 · Resultado**) mantém os parâmetros do algoritmo, o
   histórico de execuções, o gráfico da fronteira de Pareto, os critérios de
   ordenação e a comparação com a sua configuração. Cada execução do histórico tem um
   botão de lixeira que a exclui, com as opções de Pareto, após confirmação. Os termos técnicos têm
   uma dica (ⓘ) com a explicação.

O modelo matemático, os endpoints e as limitações estão em
`secure_base_back-end/docs/optimization.md`.


## Laboratório de rede

A página **Rede** mostra o que acontece com as mensagens da casa quando a
comunicação falha ou é atacada. Na rede saudável, no jamming e na queda da
fibra, acompanha um alerta de invasão do ESP32 até o celular do morador. Na
antena falsa, mostra o código de acesso da porta enviado por SMS e o resultado
em cada antena, com a antena falsa em 2G, 3G, 4G ou 5G. A API calcula e guarda o resultado; a página anima o passo a
passo e compara com o mesmo cenário sem defesas. **Aplicar na casa** faz alguém
passar pelo sensor ou, se o código foi lido, abre a porta, e os comandos do
Laboratório sofrem a perda e o atraso calculados até clicar em **Encerrar na
casa**.

Nenhum sinal ou tráfego real é gerado, e os valores são didáticos. A decisão
está em `secure_base_back-end/docs/adr/0010-laboratorio-de-rede-na-api.md`.


## Analisador de pacotes

A página **Pacotes** (exclusiva do perfil `master`) é um laboratório de
segurança de redes inspirado em analisadores de pacotes. Nenhum pacote real é
capturado ou enviado: a API gera o tráfego da casa a partir de uma semente.

1. **Capturar:** escolha **Surpresa** (o ataque fica escondido) ou um cenário de
   estudo — varredura de portas, força bruta no painel, comando falso, SYN
   flood ou ARP spoofing —, a intensidade e, se quiser, a semente.
2. **Investigar:** filtre a lista (ex.: `tcp.flags.syn == 1 && tcp.flags.ack == 0`,
   `http && ip.src != 192.168.0.20`, `arp`), abra os detalhes por camada e os
   bytes, use as Estatísticas e responda qual é o ataque e o IP de origem. A
   resposta é conferida pela API; só então os pacotes suspeitos são destacados.
   O **Modo dica** dá pistas.
3. **Defender:** monte regras de firewall (permitir, bloquear ou limitar taxa;
   vale a primeira que combinar), a política padrão e o ARP estático, e clique
   em **Aplicar e capturar de novo**. **Antes × depois** compara o ataque
   bloqueado, os falsos positivos e se a casa continuou funcionando.

No **Histórico**, cada captura tem um botão de lixeira para excluí-la, com
confirmação; excluir a captura aberta fecha o resultado.

O filtro de exibição é um parser próprio, sem `eval`, em
`src/network/traffic.ts`; a sintaxe aceita está documentada no topo do arquivo.
A decisão está em `secure_base_back-end/docs/adr/0012-analisador-de-pacotes.md`.

## Build e verificações

```powershell
npm test
npm run build
npm run preview
```

`npm test` executa os testes unitários com Vitest: cada lição de firmware
gravada na placa simulada, o roteiro de automações, as notificações, o
laboratório de rede, o filtro do analisador de pacotes, o movimento da cena e as
regras da otimização (dominância, ordenação, melhor opção e edição manual). O
build verifica os tipos com `tsc -b` e compila para produção com Vite. O workflow
[`frontend-ci.yml`](./.github/workflows/frontend-ci.yml) executa `npm ci`,
`npm test` e `npm run build` em pushes e pull requests, confere o tamanho do
pacote inicial (`scripts/check_bundle.mjs`) e guarda o `dist/` como artefato;
não realiza deploy.

## Desempenho do carregamento

- **Páginas sob demanda:** `src/ui/App.tsx` carrega cada página com
  `React.lazy`. Login e o menu vêm no pacote inicial; o resto (Landing, 3D,
  gráficos) só é baixado quando a página é aberta.
- **Bibliotecas separadas:** `vite.config.ts` coloca three.js/React Three
  Fiber, ECharts e React em arquivos próprios, reaproveitados do cache do
  navegador entre deploys.
- **ECharts modular:** `src/ui/echarts.ts` registra só os gráficos e
  componentes usados. Ao usar um tipo de série ou componente novo, registre-o
  lá, senão o gráfico não aparece.
- **Orçamento do pacote inicial:** `npm run check:bundle` (após o build) falha
  se o JS carregado na primeira tela passar de 300 KB. Ao subir o limite, anote
  o motivo no script.

Referência (novembro de 2026): o pacote inicial caiu de 2.634 KB (806 KB
gzip), quando tudo vinha num único arquivo, para cerca de 211 KB (71 KB gzip).
Os modelos `.glb` em `public/models/` (≈7 MB) continuam sem compressão.

# PROMETEU Lavrinhas — versão com coletor e banco

Site de transparência municipal de Lavrinhas-SP: vereadores, matérias,
sessões e licitações da Prefeitura em linguagem simples, com dados
oficiais do **SAPL da Câmara** e dos **dados abertos do PNCP**.

Diferença para o protótipo: aqui os números **não estão gravados no
HTML**. Um coletor baixa as fontes, grava num banco SQLite e exporta
JSONs estáticos; o site lê só esses JSONs. Se o SAPL ou o PNCP cair,
o site continua no ar com a data da última coleta visível no rodapé.

## Estrutura

```
coletor.py          baixa SAPL + PNCP -> dados/prometeu.db (SQLite)
exportar.py         banco -> site/dados/*.json
dados/prometeu.db   banco local (gerado pelo coletor)
dados/mapa-tse2024.json  mapa TSE 2024 versionado (não vem do coletor)
dados/lei-organica.json  resumo Lei Orgânica/Regimento versionado
site/               frontend estático (HTML/CSS/JS puro, sem build)
  index.html  style.css  app.js  404.html
  fotos/            fotos oficiais de candidatura TSE 2024
  abas: Início, Vereadores (+perfil), Matérias, Leis, Licitações
  (+perfil), Mapa da votação, Comparar, Lei Orgânica, Última sessão,
  Fontes e limites — com deep link por hash (#vereador/12 etc.)
  dados/*.json      gerados pelo exportar.py
deploy/             exemplos de configuração de publicação
  vercel.json       cabeçalhos de segurança p/ Vercel
  _headers          idem p/ Netlify / Cloudflare Pages
  .github/workflows/coletar.yml   coleta diária no GitHub Actions
```

## Como rodar

Requer Python 3.10+. **Zero dependência** (só biblioteca padrão).

```bash
python3 coletor.py     # coleta SAPL + PNCP (alguns minutos)
python3 exportar.py    # gera site/dados/*.json
cd site && python3 -m http.server 8000
# abrir http://localhost:8000
```

Opções úteis: `python3 coletor.py --sem-pncp` ou `--sem-sapl` para
coletar uma fonte só; `--db caminho.db` para outro banco.

O coletor respeita as fontes: pausa entre chamadas, retry com
backoff, User-Agent identificado e **para na hora se receber
HTTP 429** (limite de requisições), registrando o ocorrido na tabela
`coletas`.

## Banco de dados

SQLite com tabelas `vereadores`, `materias`, `autorias`, `sessoes`,
`presencas`, `votacoes`, `normas`, `licitacoes`, `licitacao_itens` e
`coletas` (fonte, início, fim, status e contagens de cada rodada).
Dá para inspecionar com qualquer cliente SQLite:

```bash
sqlite3 dados/prometeu.db "SELECT * FROM coletas ORDER BY id DESC LIMIT 4;"
```

## Atualização diária (1x/dia basta)

**No seu PC/servidor, com cron:**

```cron
30 6 * * * cd /caminho/prometeu-lavrinhas-app && python3 coletor.py && python3 exportar.py
```

**No GitHub Actions (recomendado se o site estiver no GitHub):**
copie `deploy/.github/workflows/coletar.yml` para
`.github/workflows/coletar.yml` do repositório. Ele coleta todo dia
às 06:30 (horário de Lavrinhas), exporta os JSONs e commita; a
hospedagem republica sozinha a cada commit.

**No Render:** crie um *Cron Job* com o mesmo comando e um disco
persistente para `dados/`, ou faça o job commitar os JSONs no
repositório. Sem disco persistente o banco some entre execuções —
mas como o coletor recria tudo do zero a cada rodada, isso não é
problema: o banco é cache tratado, não fonte da verdade.

## Como publicar o site

O `site/` é 100% estático: qualquer hospedagem de arquivos serve.

- **Vercel:** importe o repositório, *Root Directory* = `site`,
  sem comando de build. Copie `deploy/vercel.json` para dentro de
  `site/` para ativar os cabeçalhos de segurança.
- **Netlify / Cloudflare Pages:** pasta de publicação = `site`,
  sem build. Copie `deploy/_headers` para dentro de `site/`.
- **GitHub Pages:** publique a pasta `site/` (Settings → Pages).
  O GitHub Pages não permite cabeçalhos customizados; se quiser CSP,
  prefira Vercel/Netlify/Cloudflare.

Domínio próprio é opcional e se configura na hospedagem escolhida
(registro.br para `.com.br`).

## Segurança

- **Nenhuma chave no navegador.** O site só lê JSON público gerado
  localmente; não há login, formulário nem dado privado.
- **Coletor isolado:** quem fala com SAPL/PNCP é o coletor, fora do
  site. Visitante nenhum consegue disparar coleta nem alcançar o banco.
- **HTTPS** vem da hospedagem (Vercel/Netlify/Cloudflare/GitHub Pages
  já servem com certificado).
- **Cabeçalhos** de exemplo em `deploy/`: `Content-Security-Policy`
  restritiva (só recursos do próprio domínio), `X-Content-Type-Options:
  nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY` e
  `Permissions-Policy` desligando câmera/microfone/localização.

- **Exceção única na CSP — tiles do mapa:** o mapa de votação usa
  imagens de fundo (tiles) da CARTO (`https://*.basemaps.cartocdn.com`,
  dados do OpenStreetMap, com atribuição na tela). É a única origem
  externa liberada, e só em `img-src`: nenhum script, estilo ou conexão
  externa é permitido. Sem internet, os tiles somem e os polígonos dos
  bairros aparecem sobre fundo neutro, sem quebrar a página.
- **XSS:** todo texto vindo das fontes passa por escape antes de
  entrar no HTML (`esc()` no `app.js`); links externos só https
  (`linkSeguro()`), foto só arquivo local `fotos/...`.
- **Coletor:** download de documento do PNCP só de
  `https://pncp.gov.br` (allowlist), com teto de tamanho em JSON,
  documento e texto extraído, e proteção contra zip bomb em DOCX.
- **Auditoria 17/12/2026:** relatório em
  `../prometeu-lavrinhas/auditoria-seguranca.md`; testes em
  `testes/testes_seguranca.py`
  (`python3 -m unittest testes/testes_seguranca.py`).
- Ver o código-fonte no navegador (inspecionar elemento) é normal em
  qualquer site e não é vulnerabilidade: não há segredo para vazar.

## Limitações declaradas (também estão no site)

- **Sem voto individual:** o SAPL tem 0 registros de voto por
  vereador; só placar agregado.
- **Empresa vencedora documental:** os campos estruturados do PNCP não
  trazem vencedor nem valor homologado, mas os documentos oficiais
  anexados (adjudicação, ratificação, homologação) trazem empresa + CNPJ
  em parte das contratações. O coletor baixa esses documentos
  (`--so-arquivos-pncp` roda só essa parte; usa `pdftotext`/poppler para
  PDF e lê DOCX direto), extrai de forma conservadora e o site exibe com
  link para o documento. Onde o anexo é edital, parecer, relatório sem
  fornecedor ou documento escaneado sem texto, não afirmamos vencedor.
  Valores de licitação seguem **estimados**; valor de documento só
  aparece quando a ratificação declara um valor único (a coluna de valor
  do relatório de adjudicação mistura preço unitário e total, então não
  somamos).
- **Publicação atrasada:** a Prefeitura publica no PNCP com meses de
  atraso (itens de 2025 apareceram em fevereiro de 2026).
- **Presença** é calculada sobre as sessões de 2025+ que têm lista
  de presença registrada no SAPL; o denominador é exibido na tela.
- **Mapa de votação por bairro:** Lavrinhas não tem malha oficial de
  bairros no IBGE; os limites exibidos são aproximados (setores
  censitários do IBGE 2022 agrupados ao local de votação do TSE mais
  próximo), com o aviso na tela. Dados TSE 2024 versionados em
  `dados/mapa-tse2024.json` (votação por seção somada por bairro do
  local de votação; quem vota num local não mora necessariamente ali).
- **Foto dos vereadores:** fotos oficiais de candidatura do TSE 2024,
  arquivos locais em `site/fotos/` (extraídas do pacote
  `foto_cand2024_SP_div.zip` do CDN do TSE). Votos de 2024 também do
  TSE, incluindo Matheus da Costa (251) e Prof. Cleber (194), que o
  SAPL não trazia.
- A ordem dos partidos no hemiciclo é classificação editorial
  (escala de Bolognesi, Ribeiro & Codato, 2023), declarada na tela.
- Emendas impositivas: previstas na Lei Orgânica (1,0% da receita
  corrente líquida em 2026, subindo a 2,0% em 2029, metade para a
  saúde), mas sem lista pública de autor/valor/execução — por isso
  não há aba de emendas ainda.

## O que depende de você para publicar

1. Criar o repositório (GitHub) e subir esta pasta.
2. Escolher a hospedagem (Vercel, Netlify, Cloudflare Pages ou
   GitHub Pages) e conectar o repositório apontando para `site/`.
3. Ativar a coleta diária (GitHub Actions, cron ou Render).
4. (Opcional) registrar um domínio e apontar para a hospedagem.

## Divergência de números protótipo × esta versão (decisão pendente)

Os dois mostram números diferentes porque leem recortes diferentes do
SAPL. **Nenhum dos dois está "errado" sem uma definição oficial** — quem
decide o recorte é o Lucas. O recorte usado aqui está parametrizado em
`RECORTE`, no topo do `exportar.py`, e o texto dele é exibido na tela.

| Número | Protótipo | Esta versão | De onde vem |
|---|---|---|---|
| Sessões com lista de presença (denominador) | 84 | 81 | Aqui: sessões de 2025+ com registro em `sessao/presencaordemdia` (presença na ordem do dia). Protótipo: aparentemente outro endpoint/recorte de presença (ex.: `sessao/presencasessao`, presença na sessão inteira), com 84 sessões. |
| Presentes na 18ª Ordinária (04/11/2026) | 8 | 6 | Aqui: linhas de `presencaordemdia` da sessão 282. Outra leitura de presença da mesma sessão mostra 8. |
| Matérias votadas na 18ª Ordinária | 3 | 1 | Aqui: `sessao/registrovotacao` ligado à sessão via `sessao/ordemdia` (só ordem do dia). Votações do expediente não entram nesse recorte. |
| Produção do Carlão / da Ocimara | 101 / 103 | 117 / 97 | Aqui: autorias do payload da matéria (`autores` de `materia/materialegislativa`), contando coautoria, casadas ao vereador por nome normalizado. Protótipo usou outra contagem de autoria. |

Para alinhar: escolher o endpoint de presença oficial
(`presencaordemdia` × `presencasessao`), decidir se votação do
expediente conta, e regenerar protótipo e esta versão do mesmo banco.
Enquanto isso, a tela declara o recorte em uso.

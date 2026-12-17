"use strict";
// PROMETEU Lavrinhas — frontend estático.
// Lê SOMENTE os JSONs em dados/ (gerados pelo exportar.py a partir do banco).
// Nunca chama SAPL/PNCP direto e não guarda nenhuma chave.
// Compatível com CSP restritiva: sem onclick nem style inline.
// Cores e ordem esquerda -> direita dos partidos, como no protótipo aprovado
// (escala de Bolognesi, Ribeiro & Codato, Dados, 2023).
const PARTIDOS = [
  { sigla: "SOLIDARIEDADE", curto: "Solidariedade", nome: "Solidariedade", cor: "#e07b1f", nota: "6,5" },
  { sigla: "PSD", curto: "PSD", nome: "Partido Social Democrático", cor: "#2563eb", nota: "7,1" },
  { sigla: "REPUBLICANOS", curto: "Republicanos", nome: "Republicanos", cor: "#b91c1c", nota: "7,8" },
  { sigla: "PP", curto: "PP", nome: "Progressistas", cor: "#0284c7", nota: "8,2" },
  { sigla: "UNIÃO", curto: "União Brasil", nome: "União Brasil", cor: "#6d28d9", nota: "média DEM/PSL" },
];
const CORES = Object.fromEntries(PARTIDOS.map((p) => [p.sigla, p.cor]));
CORES.UNIAO = CORES["UNIÃO"];
const PAGINA = 30; // itens renderizados por vez nas listas grandes
const dados = {};
const erros = {};
const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brl = (v) => v == null ? "—" :
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
// Um único recorte rotulado em todas as telas: autorias = próprias +
// coautorias de matérias de 2025–2026 (total_materias, igual à soma da
// produção por tipo/ano); presença = percentual sobre o mesmo denominador
// declarado (presenca.total_sessoes), formatado igual em card/perfil/comparador.
const ROTULO_AUTORIAS = "autorias 2025–2026 (próprias + coautorias)";
const fmtPct = (v) => v?.percentual == null ? "—"
  : v.percentual.toFixed(1).replace(".", ",") + "%";
const titulo = (nome) => (nome || "").toLowerCase()
  .replace(/(^|\s)\S/g, (c) => c.toUpperCase());
// Busca sem acento e sem caixa: "saude" acha "saúde", "pascoa" acha "Páscoa".
const norm = (s) => String(s ?? "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase();
// Só https vira link; http e qualquer outro esquema (javascript:, data:) são descartados.
const linkSeguro = (u) => {
  try {
    const url = new URL(String(u ?? ""));
    return url.protocol === "https:" ? url.href : null;
  } catch { return null; }
};
const ancora = (u, texto) => {
  const href = linkSeguro(u);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(texto)}</a>` : "";
};


const iniciais = (nome) => titulo(nome).split(/\s+/).filter(Boolean)
  .slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const fotoLocal = (u) => /^fotos\/[A-Za-z0-9._-]+$/.test(String(u ?? "")) ? u : null;
const avatar = (v) => fotoLocal(v.foto_tse2024)
  ? `<span class="avatar"><img src="${esc(fotoLocal(v.foto_tse2024))}" alt="" loading="lazy"></span>`
  : `<span class="avatar" aria-hidden="true">${esc(iniciais(v.nome_parlamentar))}</span>`;
// Barra proporcional em SVG (atributo, sem style inline — CSP).
const barraSvg = (valor, max, classe = "") => {
  const w = max ? Math.max(0, Math.min(100, 100 * valor / max)) : 0;
  return `<span class="bar-track ${classe}"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="${w.toFixed(1)}" height="6"></rect></svg></span>`;
};
const presBar = (pct) => `<svg class="pres-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
  <rect class="fundo" width="100" height="8" rx="4"></rect>
  <rect class="cheio" width="${Math.max(0, Math.min(100, pct || 0))}" height="8" rx="4"></rect></svg>`;
// ---------- Animações dinâmicas (aprimoramento progressivo) ----------
// Sem JS, sem IntersectionObserver ou com prefers-reduced-motion, todo o
// conteúdo nasce visível: a classe .js-anim no <html> é o que liga os
// estados iniciais escondidos no CSS.
const REDUZ_MOVIMENTO = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (!REDUZ_MOVIMENTO) document.documentElement.classList.add("js-anim");
const observadorReveal = (!REDUZ_MOVIMENTO && "IntersectionObserver" in window)
  ? new IntersectionObserver((entradas) => {
      for (const e of entradas) {
        if (e.isIntersecting) {
          const alvo = e.target;
          observadorReveal.unobserve(alvo);
          alvo.classList.add("revelado");
          // Limpa as classes ao fim: hover/atraso voltam ao normal.
          const limpar = () => {
            alvo.removeAttribute("data-reveal");
            alvo.classList.remove("revelado",
              ...[...alvo.classList].filter((c) => c.startsWith("atraso-")));
          };
          alvo.addEventListener("transitionend", limpar, { once: true });
          setTimeout(limpar, 1400);
        }
      }
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" })
  : null;
// Marca blocos para reveal ao rolar, com cascata curta dentro de grades.
function prepararReveals(raiz = document) {
  if (!observadorReveal) return;
  const seletores = ".sec-head, .hero-home p, .sessao-card, .home-stats, " +
    ".home-nav, .panel, .doccard, .counter, .kv > div, .grade > .cartao, " +
    ".step, .cmp, .oficial-box, .alert, .aviso, #mapa-caixa, .bairro-btns, " +
    ".legend, .profile-head, .vs, .filtros, .seg, .btn-row, .back";
  raiz.querySelectorAll(seletores).forEach((e) => {
    if (!e.hasAttribute("data-reveal")) e.setAttribute("data-reveal", "");
  });
  // Cascata só nos primeiros de cada grade (lista longa não trava).
  raiz.querySelectorAll(".grade, .counters, .kv, .doclinks, .steps, .pres-grid")
    .forEach((grade) => {
      [...grade.children].slice(0, 8).forEach((filho, i) => {
        if (i) filho.classList.add(`atraso-${Math.min(i, 7)}`);
      });
    });
  raiz.querySelectorAll("[data-reveal]:not(.revelado)")
    .forEach((e) => observadorReveal.observe(e));
}
// Parallax sutil do hero da home + sombra do cabeçalho ao rolar.
let parallaxAgendado = false;
window.addEventListener("scroll", () => {
  if (parallaxAgendado) return;
  parallaxAgendado = true;
  requestAnimationFrame(() => {
    parallaxAgendado = false;
    document.querySelector("header")?.classList.toggle("rolou", window.scrollY > 8);
    if (REDUZ_MOVIMENTO) return;
    const hero = document.querySelector(".hero-home");
    if (hero && window.scrollY < 640) {
      const y = Math.min(14, window.scrollY * 0.08);
      hero.style.transform = `translateY(${y.toFixed(1)}px)`;
      hero.style.opacity = String(Math.max(0.55, 1 - window.scrollY / 1100));
    }
  });
}, { passive: true });

// Contador animado ao entrar na tela, uma única vez por elemento.
function animarContadores() {
  const els = document.querySelectorAll("[data-count]:not([data-contado])");
  const rodar = (e) => {
    e.dataset.contado = "1";
    const alvo = Number(e.dataset.count);
    const fmt = e.dataset.fmt === "brl" ? brl : (v) => Math.round(v).toLocaleString("pt-BR");
    if (REDUZ_MOVIMENTO || !isFinite(alvo)) { e.textContent = fmt(alvo); return; }
    const t0 = performance.now(), dur = 900;
    const passo = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      e.textContent = fmt(alvo * (1 - Math.pow(1 - k, 4)));
      if (k < 1) requestAnimationFrame(passo);
    };
    requestAnimationFrame(passo);
  };
  if (REDUZ_MOVIMENTO || !("IntersectionObserver" in window)) {
    els.forEach(rodar);
    return;
  }
  const obs = new IntersectionObserver((entradas) => {
    for (const e of entradas) {
      if (e.isIntersecting) { obs.unobserve(e.target); rodar(e.target); }
    }
  }, { threshold: 0.35 });
  els.forEach((e) => obs.observe(e));
}

const pendentes = new Set();
async function carregarUm(nome) {
  pendentes.add(nome);
  try {
    const r = await fetch(`dados/${nome}.json`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    dados[nome] = await r.json();
  } catch (e) {
    erros[nome] = e;
    console.error(`Falha ao carregar dados/${nome}.json`, e);
  } finally { pendentes.delete(nome); }
}
async function carregar() {
  // Progressivo: estrutura e esqueleto já estão no HTML; os JSONs leves
  // (resumo/vereadores/sessão) liberam a home sem esperar os pesados
  // (matérias/licitações). Cada JSON falha sozinho.
  const leves = ["resumo", "vereadores", "ultima-sessao"];
  const pesados = ["materias", "normas", "licitacoes", "mapa", "lei-organica"];
  const resto = Promise.all(pesados.map(carregarUm));
  await Promise.all(leves.map(carregarUm));
  const c = dados.resumo?.ultima_coleta;
  if (c) el("selo-coleta").textContent =
    `dados oficiais · coletados em ${new Date(c).toLocaleDateString("pt-BR")}`;
  el("rodape").textContent =
    `Dados coletados em ${c ? new Date(c).toLocaleString("pt-BR") : "data desconhecida"} ` +
    "do SAPL da Câmara e do PNCP. Site de transparência, sem vínculo oficial.";
  rotear();
  await resto;
  rotear(); // completa a seção atual se ela esperava um JSON pesado
}
function esqueletoSecao() {
  return `<div class="skeleton" role="status" aria-label="Carregando dados desta seção">
    <div class="sk sk-titulo"></div><div class="sk sk-linha"></div>
    <div class="sk sk-linha curta"></div><div class="sk sk-card"></div>
    <p class="carregando">Carregando dados desta seção…</p></div>`;
}
const DADOS_DA_ROTA = { materias: ["materias"], leis: ["normas"],
  licitacoes: ["licitacoes"], licitacao: ["licitacoes"], mapa: ["mapa"],
  "lei-organica": ["lei-organica"], vereador: ["vereadores", "materias"] };

function secaoIndisponivel(nome) {
  return `<div class="cartao"><h2>Dados indisponíveis nesta seção</h2>
    <p>Não foi possível carregar <code>dados/${esc(nome)}.json</code>.
    As outras abas continuam funcionando. Rode o coletor e o exportador (ver README).</p></div>`;
}


function hemiciclo(vereadores) {
  const titulares = vereadores.filter((v) => v.titular);
  // Cadeiras agrupadas por partido, esquerda -> direita, mais votados primeiro.
  const cadeiras = [];
  for (const partido of PARTIDOS) {
    titulares.filter((v) => (v.partido_sigla || "").toUpperCase() === partido.sigla)
      .sort((a, b) => (b.votos_recebidos || 0) - (a.votos_recebidos || 0))
      .forEach((v) => cadeiras.push({ v, partido }));
  }
  // Titular de partido fora da lista conhecida entra no fim, sem sumir.
  titulares.filter((v) => !PARTIDOS.some((p) => p.sigla === (v.partido_sigla || "").toUpperCase()))
    .forEach((v) => cadeiras.push({ v, partido: { sigla: v.partido_sigla || "", curto: v.partido_sigla || "sem partido", cor: "#94a3b8" } }));
  // "Cambuquinha" do protótipo: duas fileiras em arco (4 dentro, 5 fora p/ 9),
  // bolinhas grandes e o total de cadeiras no centro.
  const n = cadeiras.length;
  const fileiras = n >= 5 ? [Math.floor(n * 4 / 9) || 1, n - (Math.floor(n * 4 / 9) || 1)] : [n];
  const posicoes = [];
  fileiras.forEach((qtd, fileira) => {
    const raio = fileiras.length === 1 ? 190 : (fileira === 0 ? 118 : 190);
    for (let k = 0; k < qtd; k++) {
      const ang = Math.PI - (k + 0.5) / qtd * Math.PI;
      posicoes.push({ x: 360 + raio * Math.cos(ang), y: 372 - raio * Math.sin(ang), ang });
    }
  });
  // Ordem angular no arco: cada partido fica contíguo, esquerda -> direita.
  posicoes.map((_, i) => i).sort((a, b) => posicoes[b].ang - posicoes[a].ang)
    .forEach((idx, ordem) => { posicoes[idx].cadeira = cadeiras[ordem]; });
  const pontos = posicoes.map(({ x, y, cadeira: { v, partido } }) =>
    `<a class="seat-link" href="#vereador/${encodeURIComponent(v.id)}" data-partido-cadeira="${esc(partido.sigla)}"
      aria-label="Abrir perfil de ${esc(titulo(v.nome_parlamentar))}, ${esc(partido.curto)}">
      <circle class="seat" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="24" fill="${partido.cor}">
      <title>${esc(titulo(v.nome_parlamentar))} · ${esc(partido.curto)} (toque para abrir o perfil)</title></circle></a>`).join("");
  const legenda = PARTIDOS
    .map((partido) => ({ partido, n: titulares.filter((v) => (v.partido_sigla || "").toUpperCase() === partido.sigla).length }))
    .filter(({ n: qtd }) => qtd > 0)
    .map(({ partido, n: qtd }) => `<button type="button" data-partido="${esc(partido.sigla)}" aria-pressed="false"
      aria-label="${esc(partido.curto)}, ${qtd} cadeira${qtd > 1 ? "s" : ""}">
      <i class="cor-${partido.cor.slice(1)}"></i>${esc(partido.curto)} · ${qtd}</button>`).join("");
  const listaTextual = cadeiras.map(({ v, partido }) =>
    `${titulo(v.nome_parlamentar)} (${partido.curto})`).join(", ");
  return `<div class="hemi-wrap">
    <svg id="hemiciclo" viewBox="125 135 470 255" role="group"
      aria-label="Hemiciclo da Câmara: ${n} cadeiras por partido, da esquerda para a direita">${pontos}
      <text class="hemi-num" x="360" y="328" text-anchor="middle">${n}</text>
      <text class="hemi-lab" x="360" y="358" text-anchor="middle">cadeiras</text></svg>
    <div class="hemi-ends" aria-hidden="true"><span>← esquerda</span><span>direita →</span></div>
    <div class="party-legend" role="group" aria-label="Partidos da Câmara">${legenda}</div>
    <div id="party-pop" aria-live="polite"></div>
    <p class="note hemi-nota">Ordem esquerda → direita pela escala de
    Bolognesi, Ribeiro &amp; Codato (<i>Dados</i>, 2023; survey com cientistas políticos, 0–10):
    Solidariedade 6,5 · PSD 7,1 · Republicanos 7,8 · PP 8,2 · União Brasil pela média dos partidos que o formaram (DEM e PSL).
    É a posição nacional do partido, não do vereador — e, nessa escala, a Câmara atual não tem partido de esquerda.</p>
    <details class="hemi-lista"><summary>Lista textual das cadeiras</summary><p>${esc(listaTextual)}</p></details>
  </div>`;
}

function home() {
  if (!dados.resumo || !dados.vereadores) return secaoIndisponivel("resumo/vereadores");
  const c = dados.resumo.contadores;
  const s = dados["ultima-sessao"];
  const titulares = dados.vereadores.filter((v) => v.titular);
  const nPartidos = new Set(titulares.map((v) => v.partido_sigla)).size;
  const coleta = dados.resumo.ultima_coleta
    ? new Date(dados.resumo.ultima_coleta).toLocaleDateString("pt-BR") : "—";
  return `
  <div class="hero hero-home">
    <h1><span class="linha"><span class="linha-inner">Câmara dos Vereadores</span></span><span class="linha"><span class="linha-inner">de Lavrinhas</span></span></h1>
    <p>${titulares.length} vereadores · legislatura 2025–2028 · ${nPartidos} partidos.<br>
    Passe o mouse ou toque num partido para ver quem está nele.</p>
  </div>
  ${hemiciclo(dados.vereadores)}
  ${s ? `<button class="sessao-card" id="btn-resumo-sessao" type="button"
      aria-label="Abrir o resumo da última sessão com registro completo no SAPL">
    <span class="lab">Última sessão com registro completo</span>
    <span class="titulo">${esc(s.rotulo || "Sessão")}</span>
    <span class="nums"><span><b>${esc(s.data_inicio)}</b></span>
      <span><b>${esc(s.presentes.length)}</b> presentes</span>
      <span><b>${esc(s.votadas.length)}</b> matéria(s) votada(s)</span></span>
    <span class="cta">Ver o resumo da sessão</span></button>
    ${s.url_video ? `<p class="centro">${ancora(s.url_video, "Assistir à sessão no YouTube")}</p>` : ""}
    <p class="note centro">${esc(s.recorte || "")}</p>` : ""}
  <div class="home-stats">
    <span><b data-count="${esc(c.materias_2025_2026)}">${esc(c.materias_2025_2026)}</b> matérias em 2025–2026</span>
    <span><b data-count="${esc(c.normas_2025_2026)}">${esc(c.normas_2025_2026)}</b> normas em 2025–2026</span>
    <span><b data-count="${esc(c.licitacoes)}">${esc(c.licitacoes)}</b> licitações no PNCP</span>
    <span><b data-count="${esc(c.licitacoes_valor_estimado)}" data-fmt="brl">${brl(c.licitacoes_valor_estimado)}</b> estimados somados</span>
    <span>dados oficiais coletados em <b>${coleta}</b></span>
  </div>
  <div class="home-nav">
    <button type="button" data-goto="vereadores">Ver os vereadores</button>
    <button type="button" class="ghost" data-goto="materias">Buscar matérias e leis</button>
    <button type="button" class="ghost" data-goto="mapa">Mapa da votação</button>
    <button type="button" class="ghost" data-goto="licitacoes">Licitações da Prefeitura</button>
  </div>
  <p class="note centro">O que ainda não dá para mostrar — voto individual e emendas
  impositivas — está declarado em <a href="#fontes">Fontes e limites</a>.</p>`;
}



function vereadores() {
  if (!dados.vereadores) return secaoIndisponivel("vereadores");
  const recorte = dados.resumo?.recorte_presenca || "";
  const titulares = dados.vereadores.filter((v) => v.titular).length;
  return `<section>
    <div class="sec-head"><h2>Vereadores</h2>
      <span class="hint">2025–2028 · ${titulares} titulares + ${dados.vereadores.length - titulares} suplente · toque para abrir o perfil</span></div>
    <p class="note">${esc(recorte)}</p>
    <div class="grade">` + dados.vereadores.map((v) => `
    <div class="cartao">
      <div class="top">${avatar(v)}
        <div><h3><a href="#vereador/${encodeURIComponent(v.id)}">${esc(titulo(v.nome_parlamentar))}</a>${v.titular ? "" : '<span class="tag">suplente</span>'}</h3>
        <span class="party">${esc(v.partido_sigla || "sem partido")}</span></div>
      </div>
      <div class="stats">
        <div><b>${esc(v.total_materias)}</b><span>${ROTULO_AUTORIAS}</span></div>
        <div><b>${fmtPct(v.presenca)}</b><span>presença (${esc(v.presenca.presentes)}/${esc(v.presenca.total_sessoes)})</span></div>
        <div><b>${esc(v.votos_recebidos ?? "—")}</b><span>votos em 2024</span></div>
      </div>
      <p class="pres-line">Presente em <b>${esc(v.presenca.presentes)} de ${esc(v.presenca.total_sessoes)}</b>
        sessões com lista${v.titular ? "" : " (suplente só é convocado quando um titular se afasta)"}
        ${presBar(v.presenca.percentual)}</p>
      ${v.profissao ? `<p class="muted">${esc(v.profissao)}</p>` : ""}
      ${v.email ? `<p class="muted">Contato da assessoria parlamentar da Câmara: ${esc(v.email)}</p>` : ""}
      <p><a href="#vereador/${encodeURIComponent(v.id)}">Ver perfil completo</a></p>
    </div>`).join("") + `</div>
    <p class="note">Fotos e votos de 2024: TSE (fotos oficiais de candidatura).</p>
  </section>`;
}


// Lista paginada genérica: renderiza PAGINA itens por vez, com contador e "ver mais".
function listaPaginada(idLista, itens, renderItem) {
  let mostrados = Math.min(PAGINA, itens.length);
  const desenhar = (animarDesde = 0) => {
    el(idLista).innerHTML =
      `<p class="result-count" role="status">Mostrando ${mostrados} de ${itens.length} resultado(s).</p>` +
      itens.slice(0, mostrados).map(renderItem).join("") +
      (mostrados < itens.length
        ? `<button type="button" class="more" id="${idLista}-mais">Mostrar mais</button>` : "");
    // Reveal ao rolar só no lote recém-renderizado; o que já estava na
    // tela volta sem animação (sem piscar ao clicar em "Mostrar mais").
    if (observadorReveal) {
      el(idLista).querySelectorAll(":scope > .item, :scope > li")
        .forEach((item, i) => {
          if (i >= animarDesde) {
            item.setAttribute("data-reveal", "");
            const pos = i - animarDesde;
            if (pos > 0 && pos < 8) item.classList.add(`atraso-${pos}`);
            observadorReveal.observe(item);
          }
        });
    }
    const btn = el(`${idLista}-mais`);
    if (btn) btn.addEventListener("click", () => {
      const antes = mostrados;
      mostrados = Math.min(mostrados + PAGINA, itens.length);
      desenhar(antes);
    });
  };
  if (!itens.length) {
    el(idLista).innerHTML = "<div class=\"empty\">Nenhum resultado encontrado. Tente outra palavra, sem acento mesmo.</div>";
    return;
  }
  desenhar();
}


const segMateriasLeis = (ativa) => `<div class="seg" role="group" aria-label="Tipo de lista">
  <button type="button" data-seg="materias" aria-pressed="${ativa === "materias"}">Matérias</button>
  <button type="button" data-seg="leis" aria-pressed="${ativa === "leis"}">Leis e normas</button></div>`;
function ligarSeg() {
  document.querySelectorAll("[data-seg]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.seg)));
}


function materias() {
  if (!dados.materias) return secaoIndisponivel("materias");
  return `<section>
    <div class="sec-head"><h2>Matérias e leis</h2>
      <span class="hint">título em linguagem simples, ementa oficial em cada item</span></div>
    ${segMateriasLeis("materias")}
    <div class="filtros">
      <div><label for="busca-materia">Buscar</label>
        <input id="busca-materia" type="search" placeholder="Ex.: rua, saude, escola, iluminação…"></div>
      <div><label for="ano-materia">Ano</label>
        <select id="ano-materia"><option value="">2025 e 2026</option>
        <option>2026</option><option>2025</option></select></div>
    </div><div id="lista-materias"></div>
  </section>`;
}


function filtrarMaterias() {
  const q = norm(el("busca-materia").value.trim());
  const ano = el("ano-materia").value;
  const lista = dados.materias.filter((m) =>
    (!ano || String(m.ano) === ano) &&
    (!q || norm(m.titulo_popular + " " + (m.ementa || "") + " " + m.autores.join(" ")).includes(q)));
  listaPaginada("lista-materias", lista, (m) => `
    <article class="item">
      <div class="meta"><span class="chip">${esc(m.tipo_descricao || "Matéria")} nº ${esc(m.numero)}/${esc(m.ano)}</span>
        <span>${esc(m.data_apresentacao || "")}</span></div>
      <p class="pop-title">${esc(m.titulo_popular)}</p>
      <p class="authors">Autoria: <b>${esc(m.autores.join(", ") || "autor não informado")}</b></p>
      <details class="oficial"><summary>Ementa oficial</summary><p>${esc(m.ementa)}</p></details>
      <p>${ancora(m.link_oficial, "Documento oficial ↗")}</p>
    </article>`);
}



function leis() {
  if (!dados.normas) return secaoIndisponivel("normas");
  return `<section>
    <div class="sec-head"><h2>Matérias e leis</h2>
      <span class="hint">leis e normas municipais de 2025–2026, em linguagem simples</span></div>
    ${segMateriasLeis("leis")}
    <div class="filtros">
      <div><label for="busca-lei">Buscar</label>
        <input id="busca-lei" type="search" placeholder="Ex.: saude, educacao, taxa…"></div>
      <div><label for="ano-lei">Ano</label>
        <select id="ano-lei"><option value="">2025 e 2026</option>
        <option>2026</option><option>2025</option></select></div>
    </div><div id="lista-leis"></div>
  </section>`;
}


function filtrarLeis() {
  const q = norm(el("busca-lei").value.trim());
  const ano = el("ano-lei").value;
  const lista = dados.normas.filter((n) =>
    (!ano || String(n.ano) === ano) &&
    (!q || norm(n.titulo_popular + " " + (n.ementa || "")).includes(q)));
  listaPaginada("lista-leis", lista, (n) => `
    <article class="item">
      <div class="meta"><span class="chip">${esc(n.tipo || "Norma")} nº ${esc(n.numero)}/${esc(n.ano)}</span>
        <span>${esc(n.data || "")}</span></div>
      <p class="pop-title">${esc(n.titulo_popular || n.ementa)}</p>
      <details class="oficial"><summary>Ementa oficial</summary><p>${esc(n.ementa)}</p></details>
      <p>${ancora(n.link_oficial, "Texto oficial ↗")}</p>
    </article>`);
}



function blocoVencedores(l) {
  const vs = l.vencedores || [];
  if (!vs.length) return `<p>Empresa vencedora não consta nos documentos
    oficiais anexados a esta contratação no PNCP — por isso não afirmamos
    quem ganhou. Os documentos estão linkados abaixo.</p>`;
  const linhas = vs.map((v) => `<li><b>${esc(v.nome || "Empresa (nome não extraível do documento)")}</b>
    · CNPJ ${esc(v.cnpj)}${v.lotes > 1 ? ` · ${esc(v.lotes)} lotes/itens adjudicados` : ""}
    ${v.valor_documento ? ` · valor declarado no documento: <b>${brl(v.valor_documento)}</b>` : ""}
    <br><span class="muted">Fonte: documento oficial “${esc(v.documento_titulo)}” no PNCP —
    ${ancora(v.documento_url, "abrir documento ↗")}</span></li>`).join("");
  return `<p>Extraído dos documentos oficiais anexados no PNCP
    (adjudicação/ratificação/homologação), não dos campos estruturados:</p>
    <ul>${linhas}</ul>`;
}

function blocoArquivos(l) {
  const arqs = l.arquivos || [];
  if (!arqs.length) return "";
  return `<div class="sec-head"><h2>Documentos oficiais no PNCP</h2></div>
    <ul>${arqs.map((a) => `<li>${ancora(a.url, (a.titulo || "Documento") + " ↗")}
      <span class="muted">(${esc(a.tipo || "documento")})</span></li>`).join("")}</ul>`;
}

function licitacoes() {
  if (!dados.licitacoes) return secaoIndisponivel("licitacoes");
  const total = dados.licitacoes.reduce((a, l) => a + (l.valor_estimado || 0), 0);
  const itens = dados.licitacoes.reduce((a, l) => a + l.itens.length, 0);
  return `<section>
    <div class="sec-head"><h2>Licitações da Prefeitura</h2>
      <span class="hint">pregões presenciais e dispensas publicados no PNCP</span></div>
    <div class="counters" id="lic-counters">
      <div class="counter"><div class="num" data-count="${dados.licitacoes.length}">${dados.licitacoes.length}</div>
        <div class="lab">contratações publicadas</div></div>
      <div class="counter"><div class="num" data-count="${total}" data-fmt="brl">${brl(total)}</div>
        <div class="lab">valor estimado somado</div></div>
      <div class="counter"><div class="num" data-count="${itens}">${itens.toLocaleString("pt-BR")}</div>
        <div class="lab">itens detalhados</div></div>
      <div class="counter"><div class="num" data-count="${dados.licitacoes.filter((l) => (l.vencedores || []).length).length}">${dados.licitacoes.filter((l) => (l.vencedores || []).length).length}</div>
        <div class="lab">com empresa vencedora nos documentos oficiais</div></div>
    </div>
    <p class="note">Título em <b>linguagem simples</b>, objeto oficial em cada item.
    Toque numa licitação para abrir o perfil e ver <b>quanto foi estimado para cada item</b>.
    Valores <b>estimados</b>: os campos do PNCP não trazem vencedor nem valor
    homologado, mas os <b>documentos oficiais anexados</b> trazem em parte das
    contratações — é de lá que extraímos, sempre com link para o documento.</p>
    <div class="filtros">
      <div><label for="busca-licitacao">Buscar</label>
        <input id="busca-licitacao" type="search" placeholder="Ex.: merenda, combustivel, pascoa…"></div>
      <div><label for="ano-licitacao">Ano</label>
        <select id="ano-licitacao"><option value="">Todos os anos</option>
        <option>2026</option><option>2025</option><option>2024</option></select></div>
      <div><label for="ordem-licitacao">Ordenar por</label>
        <select id="ordem-licitacao"><option value="valor">Maior valor</option>
        <option value="data">Mais recentes</option></select></div>
    </div><div id="lista-licitacoes"></div>
  </section>`;
}

function filtrarLicitacoes() {
  const q = norm(el("busca-licitacao").value.trim());
  const ano = el("ano-licitacao").value;
  const ordem = el("ordem-licitacao").value;
  const lista = dados.licitacoes.filter((l) =>
    (!ano || String(l.ano) === ano) &&
    (!q || norm(l.titulo_popular + " " + (l.objeto || "")).includes(q)));
  lista.sort((a, b) => ordem === "valor"
    ? (b.valor_estimado || 0) - (a.valor_estimado || 0)
    : (b.data_publicacao || "").localeCompare(a.data_publicacao || ""));
  // Itens só são montados quando o <details> é aberto (não renderiza 1.112 linhas de uma vez).
  const maior = Math.max(...lista.map((l) => l.valor_estimado || 0), 1);
  listaPaginada("lista-licitacoes", lista, (l, i) => `
    <article class="item lic-item">
      <div>
        <div class="meta"><span class="chip">${esc(l.modalidade)} nº ${esc(l.numero)}/${esc(l.ano)}</span>
          <span>publicado em ${esc(l.data_publicacao)}</span></div>
        <p class="pop-title"><a href="#licitacao/${encodeURIComponent(l.numero_controle_pncp)}">${esc(l.titulo_popular)}</a></p>
      </div>
      <div class="valor"><b>${brl(l.valor_estimado)}</b><span>valor estimado</span></div>
      ${barraSvg(l.valor_estimado || 0, maior)}
      <details class="oficial" data-licitacao="${i}"><summary>Objeto oficial e itens (${l.itens.length})</summary>
        <p>${esc(l.objeto)}</p>
        <div class="itens-licitacao"></div>
      </details>
      <p><a class="abrir" href="#licitacao/${encodeURIComponent(l.numero_controle_pncp)}">Abrir perfil da licitação</a></p>
    </article>`);
}


function sessao() {
  const s = dados["ultima-sessao"];
  if (!s) return secaoIndisponivel("ultima-sessao");
  const fotoPorNome = new Map((dados.vereadores || []).map((v) =>
    [norm(v.nome_parlamentar), v]));
  const pessoa = (p) => {
    const v = fotoPorNome.get(norm(p.nome_parlamentar));
    return `<li>${v ? avatar(v) : `<span class="avatar" aria-hidden="true">${esc(iniciais(p.nome_parlamentar))}</span>`}
      ${esc(titulo(p.nome_parlamentar))}</li>`;
  };
  return `<a class="back" href="#home">← Voltar ao início</a>
  <section>
    <div class="sec-head"><h2>${esc(s.rotulo || "Sessão")}</h2>
      <span class="hint">${esc(s.data_inicio)} ${esc(s.hora_inicio || "")}</span></div>
    <p class="note">${esc(s.recorte || "")}</p>
    <div class="btn-row">
      ${s.url_video ? `<a class="yt" href="${esc(linkSeguro(s.url_video) || "#")}" target="_blank" rel="noopener noreferrer">Assistir no YouTube</a>` : ""}
      ${ancora(s.url_pauta, "Pauta oficial ↗")}
      ${ancora(s.url_ata, "Ata oficial ↗")}
    </div>
    <div class="pres-grid">
      <div class="panel"><h3>Presentes (${esc(s.presentes.length)})</h3>
        <ul class="pres-list">${s.presentes.map(pessoa).join("") || "<li>—</li>"}</ul></div>
      <div class="panel"><h3>O que foi votado</h3>
        ${s.votadas.length ? s.votadas.map((v) => `
          <p class="pop-title">${esc(v.titulo_popular)}</p>
          <p class="muted">${esc(v.tipo_descricao || "")} nº ${esc(v.numero)}/${esc(v.ano)} ·
            <span class="placar">${esc(v.votos_sim ?? "—")} a favor · ${esc(v.votos_nao ?? "—")} contra · ${esc(v.abstencoes ?? "—")} abstenções</span><br>
            ${ancora(v.link_oficial, "documento oficial ↗")}</p>`).join("")
          : "<p>Nenhuma votação registrada nesta sessão no SAPL.</p>"}
        <p class="muted">O SAPL não registra voto individual: só o placar agregado.</p></div>
    </div>
  </section>`;
}



function fontes() {
  if (!dados.resumo) return secaoIndisponivel("resumo");
  return `<section>
    <div class="sec-head"><h2>Fontes e limites</h2>
      <span class="hint">de onde vem cada número — e o que a fonte não publica</span></div>
    <div class="panel"><h3>Fontes oficiais</h3>
      <p>API do SAPL da Câmara Municipal de Lavrinhas e dados abertos do PNCP
      (Prefeitura, CNPJ 45.200.029/0001-55). Fotos e votos de 2024: TSE.
      Limites de bairro do mapa são aproximados (sem malha oficial do IBGE),
      agrupados por local de votação do TSE.</p>
      <p class="muted">Última coleta: ${esc(dados.resumo.ultima_coleta || "—")}.</p></div>
    <div class="alert"><h3>Limites declarados</h3>
      <ul>${dados.resumo.limitacoes.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>
  </section>`;
}



// ---------- Mapa de votação TSE 2024 ----------
const CORES_MAPA = ["#facc15", "#38bdf8", "#22c55e", "#f97316", "#e879f9",
  "#f87171", "#a3e635", "#2dd4bf", "#fbbf24", "#818cf8", "#fb7185"];
let bairroSelecionado = null;
function corVencedor(nome) {
  const vencedores = [...new Set((dados.mapa?.bairros || [])
    .map((b) => b.ranking[0]?.nome))];
  const i = vencedores.indexOf(nome);
  return CORES_MAPA[(i < 0 ? 0 : i) % CORES_MAPA.length];
}
// Mapa-base: tiles CARTO (dados OpenStreetMap) sob os polígonos, com
// pan/zoom próprios (sem biblioteca externa). Sem internet, os tiles
// somem e os polígonos ficam sobre fundo neutro.
const mapaVista = { lat: -22.522, lng: -44.897, zoom: 12 };
function mercator(lat, lng, zoom) {
  const escala = 256 * 2 ** zoom;
  const x = (lng + 180) / 360 * escala;
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * escala;
  return [x, y];
}
function desenharMapa() {
  const caixa = document.getElementById("mapa-caixa");
  if (!caixa || !dados.mapa) return;
  const W = caixa.clientWidth || 640, H = caixa.clientHeight || 480;
  const { lat, lng, zoom } = mapaVista;
  const [cx, cy] = mercator(lat, lng, zoom);
  const proj = (la, ln) => { const [x, y] = mercator(la, ln, zoom); return [x - cx + W / 2, y - cy + H / 2]; };
  // tiles
  const tiles = [];
  const x0 = Math.floor((cx - W / 2) / 256), x1 = Math.floor((cx + W / 2) / 256);
  const y0 = Math.floor((cy - H / 2) / 256), y1 = Math.floor((cy + H / 2) / 256);
  const sub = "abcd";
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    const s = sub[Math.abs(tx + ty) % 4];
    tiles.push(`<img class="mapa-tile" alt="" draggable="false" loading="lazy"
      src="https://${s}.basemaps.cartocdn.com/light_all/${zoom}/${tx}/${ty}.png"
      data-x="${tx * 256 - cx + W / 2}" data-y="${ty * 256 - cy + H / 2}">`);
  }
  // um caminho por bairro (geometria dissolvida): preenchimento de todos
  // os anéis sem contorno interno; contorno branco só no anel externo.
  const porBairro = Object.fromEntries(dados.mapa.bairros.map((b) => [b.bairro, b]));
  const feats = [...dados.mapa.geojson.features].sort((a, b) =>
    (porBairro[b.properties.bairro]?.total || 0) - (porBairro[a.properties.bairro]?.total || 0));
  const paths = feats.map((f) => {
    const bairro = f.properties.bairro;
    const venc = porBairro[bairro]?.ranking[0];
    const sel = bairroSelecionado === bairro;
    const polys = f.geometry.type === "MultiPolygon"
      ? f.geometry.coordinates : [f.geometry.coordinates];
    const anelPath = (anel) => "M" + anel.map(([ln, la]) =>
      proj(la, ln).map((v) => v.toFixed(1)).join(",")).join("L") + "Z";
    const todos = polys.flatMap((p) => p.map(anelPath)).join("");
    const externos = polys.map((p) => anelPath(p[0])).join("");
    return `<path d="${todos}" fill="${corVencedor(venc?.nome)}" fill-opacity="0.55"
        fill-rule="evenodd" stroke="none" data-bairro="${esc(bairro)}" tabindex="0" role="button"
        aria-label="${esc(bairro)}: mais votado ${esc(venc?.nome || "")} com ${esc(venc?.votos ?? 0)} votos">
        <title>${esc(bairro)} — ${esc(venc?.nome || "")}: ${esc(venc?.votos ?? 0)} votos</title></path>
      <path d="${externos}" fill="none" stroke="${sel ? "#101a22" : "#ffffff"}"
        stroke-width="${sel ? 3 : 2}" stroke-linejoin="round" pointer-events="none"
        data-contorno="${esc(bairro)}"></path>`;
  }).join("");
  const pontos = dados.mapa.bairros.flatMap((b) => b.locais.map((l) => {
    const [px, py] = proj(l.lat, l.lng);
    return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="#ffffff"
      stroke="#101a22" stroke-width="2" pointer-events="none">
      <title>${esc(l.nome)} (${esc(b.bairro)})</title></circle>`;
  })).join("");
  caixa.innerHTML = tiles.join("")
    + `<svg id="mapa-svg" viewBox="0 0 ${W} ${H}" role="img"
        aria-label="Mapa de Lavrinhas com o vereador mais votado em 2024 em cada bairro">${paths}${pontos}</svg>`
    + `<div class="mapa-zoom"><button type="button" data-zoom="1" aria-label="Aproximar mapa">+</button>
       <button type="button" data-zoom="-1" aria-label="Afastar mapa">−</button></div>
       <div class="mapa-atrib">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
       © <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a></div>
       <div id="mapa-tip" hidden></div>`;
  caixa.querySelectorAll(".mapa-tile").forEach((img) => {
    img.style.left = img.dataset.x + "px";
    img.style.top = img.dataset.y + "px";
    img.addEventListener("error", () => img.remove());
  });
  ligarInteracaoMapa(caixa);
}
function ligarInteracaoMapa(caixa) {
  const tip = caixa.querySelector("#mapa-tip");
  const escolher = (nome) => {
    bairroSelecionado = nome;
    document.querySelectorAll("[data-bairro-btn]").forEach((btn) =>
      btn.setAttribute("aria-pressed", btn.dataset.bairroBtn === nome ? "true" : "false"));
    desenharMapa();
    abrirDrawerBairro();
  };
  caixa.querySelectorAll("path[data-bairro]").forEach((path) => {
    path.addEventListener("click", () => { if (!mapaArrastou) escolher(path.dataset.bairro); });
    path.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); escolher(path.dataset.bairro); }
    });
    const mostrarTip = (e) => {
      const b = dados.mapa.bairros.find((x) => x.bairro === path.dataset.bairro);
      if (!b) return;
      const validos = b.total - b.branco - b.nulo;
      tip.innerHTML = `<b>${esc(b.bairro)}</b>` + b.ranking.slice(0, 5).map((r, i) =>
        `<span>${i + 1}º ${esc(r.nome)} — ${esc(r.votos)} votos (${(100 * r.votos / validos).toFixed(1).replace(".", ",")}%)</span>`).join("");
      const r = caixa.getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = Math.min(r.width - 230, Math.max(8, (e.clientX || r.left + 16) - r.left + 12)) + "px";
      tip.style.top = Math.max(8, (e.clientY || r.top + 16) - r.top + 12) + "px";
    };
    path.addEventListener("pointermove", mostrarTip);
    path.addEventListener("focus", mostrarTip);
    path.addEventListener("pointerleave", () => { tip.hidden = true; });
    path.addEventListener("blur", () => { tip.hidden = true; });
  });
  caixa.querySelectorAll("[data-zoom]").forEach((btn) =>
    btn.addEventListener("click", () => {
      mapaVista.zoom = Math.max(11, Math.min(16, mapaVista.zoom + Number(btn.dataset.zoom)));
      desenharMapa();
    }));
}
let mapaArrastou = false;
function ligarMapa() {
  const caixa = document.getElementById("mapa-caixa");
  if (!caixa) return;
  desenharMapa();
  document.querySelectorAll("[data-bairro-btn]").forEach((btn) =>
    btn.addEventListener("click", () => {
      bairroSelecionado = btn.dataset.bairroBtn;
      document.querySelectorAll("[data-bairro-btn]").forEach((b2) =>
        b2.setAttribute("aria-pressed", b2 === btn ? "true" : "false"));
      desenharMapa();
      abrirDrawerBairro();
    }));
  let arrasto = null;
  caixa.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a")) return;
    arrasto = { x: e.clientX, y: e.clientY, lat: mapaVista.lat, lng: mapaVista.lng };
    mapaArrastou = false;
  });
  caixa.addEventListener("pointermove", (e) => {
    if (!arrasto) return;
    const dx = e.clientX - arrasto.x, dy = e.clientY - arrasto.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) mapaArrastou = true;
    if (!mapaArrastou) return;
    const escala = 256 * 2 ** mapaVista.zoom;
    mapaVista.lng = arrasto.lng - dx / escala * 360;
    const s = Math.sin(arrasto.lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * escala - dy;
    mapaVista.lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / escala))) * 180 / Math.PI;
    desenharMapa();
  });
  const fim = () => { arrasto = null; setTimeout(() => { mapaArrastou = false; }, 50); };
  caixa.addEventListener("pointerup", fim);
  caixa.addEventListener("pointercancel", fim);
  caixa.addEventListener("wheel", (e) => {
    e.preventDefault();
    mapaVista.zoom = Math.max(11, Math.min(16, mapaVista.zoom + (e.deltaY < 0 ? 1 : -1)));
    desenharMapa();
  }, { passive: false });
  let redim;
  window.addEventListener("resize", () => {
    clearTimeout(redim);
    redim = setTimeout(() => { if (document.getElementById("mapa-caixa")) desenharMapa(); }, 150);
  });
}

function detalheBairro(b) {
  const validos = b.total - b.branco - b.nulo;
  return `<h2>${esc(b.bairro)}</h2>
    <p class="meta-line">${b.eleitores.toLocaleString("pt-BR")} eleitores aptos ·
    ${validos.toLocaleString("pt-BR")} votos válidos para vereador
    (legenda ${b.legenda}, brancos ${b.branco}, nulos ${b.nulo}) ·
    ${b.ranking.length} candidatos com voto aqui.</p>
    <p class="meta-line">Local(is) de votação: ${b.locais.map((l) =>
      `${esc(l.nome)} — ${esc(l.endereco)} (seções ${l.secoes.join(", ")})`).join("; ")}</p>
    <div id="ranking-bairro"></div>`;
}


function mapa() {
  if (!dados.mapa) return secaoIndisponivel("mapa");
  if (!bairroSelecionado) bairroSelecionado = dados.mapa.bairros[0].bairro;
  const vencedores = [...new Map(dados.mapa.bairros.map((b) =>
    [b.ranking[0].nome, b.ranking[0]])).values()];
  const dot = (nome) => `<svg class="ponto-legenda" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="6" fill="${corVencedor(nome)}"></circle></svg>`;
  return `<section>
    <div class="sec-head"><h2>Mapa da votação de 2024</h2>
      <span class="hint">vereador mais votado em cada bairro</span></div>
    <p class="note">Toque num bairro — no mapa ou nos botões — para abrir o painel
    com todos os candidatos e os votos ali. Os pontos brancos são os locais de votação.</p>
    <p class="aviso">${esc(dados.mapa.aviso_limites)}</p>
    <div class="bairro-btns" role="group" aria-label="Escolher bairro">
    ${dados.mapa.bairros.map((b) => `<button type="button" data-bairro-btn="${esc(b.bairro)}"
      aria-pressed="${b.bairro === bairroSelecionado}">${dot(b.ranking[0].nome)}${esc(b.bairro)}</button>`).join("")}
    </div>
    <div id="mapa-caixa" aria-label="Mapa interativo dos bairros de Lavrinhas"></div>
    <div class="legend">${vencedores.map((v) =>
      `<span>${dot(v.nome)}${esc(v.nome)}${v.eleito ? "" : " (não eleito)"}</span>`).join("")}</div>
    <p class="note">${esc(dados.mapa.fonte)}</p>
  </section>`;
}


function fecharDrawer() {
  document.querySelectorAll(".drawer, .drawer-back").forEach((e) => e.remove());
  document.removeEventListener("keydown", escDrawer);
}
function escDrawer(e) { if (e.key === "Escape") fecharDrawer(); }
function abrirDrawerBairro() {
  fecharDrawer();
  const b = dados.mapa.bairros.find((x) => x.bairro === bairroSelecionado);
  const fundo = document.createElement("div");
  fundo.className = "drawer-back";
  fundo.addEventListener("click", fecharDrawer);
  const painel = document.createElement("aside");
  painel.className = "drawer";
  painel.setAttribute("role", "dialog");
  painel.setAttribute("aria-label", `Votação em ${b.bairro}`);
  painel.innerHTML = `<button type="button" class="close" aria-label="Fechar painel">×</button>`
    + detalheBairro(b);
  painel.querySelector(".close").addEventListener("click", fecharDrawer);
  document.body.append(fundo, painel);
  document.addEventListener("keydown", escDrawer);
  painel.querySelector(".close").focus();
  const validos = b.total - b.branco - b.nulo;
  const maior = b.ranking[0]?.votos || 1;
  listaPaginada("ranking-bairro", b.ranking, (r, i) => `
    <li class="voto-item"><span class="pos">${i + 1}º</span>
      <span class="nm">${esc(r.nome)}${r.eleito ? ' <span class="tag">eleito</span>' : ""}
      ${r.suplente ? ' <span class="tag">suplente</span>' : ""}
      <small>nº ${esc(r.numero)}</small></span>
      <span class="qt">${esc(r.votos)}<small>${(100 * r.votos / validos).toFixed(1).replace(".", ",")}% dos válidos</small></span>
      ${barraSvg(r.votos, maior)}</li>`);
  const lista = el("ranking-bairro");
  const itens = lista.querySelectorAll(".voto-item");
  if (itens.length) {
    const ul = document.createElement("ul");
    ul.className = "voto-rank";
    itens[0].before(ul);
    itens.forEach((li) => ul.append(li));
  }
}
// ---------- Lei Orgânica e Regimento ----------

function leiOrganica() {
  const d = dados["lei-organica"];
  if (!d) return secaoIndisponivel("lei-organica");
  const card = (c) => `<div class="doccard"><h3>${esc(c.titulo)}</h3>
    <p>${esc(c.resumo)}</p>
    <p>${c.links.map((l) => {
      const href = linkSeguro(l.url);
      return href ? `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(l.rotulo)} ↗</a>` : "";
    }).join("")}</p></div>`;
  return `<section>
    <div class="sec-head"><h2>Lei Orgânica e Regimento</h2>
      <span class="hint">as duas regras do jogo da Câmara, em linguagem simples</span></div>
    <p class="note">Resumo a partir dos textos oficiais — vale o documento, não o resumo.</p>
    <div class="doclinks">${card(d.lei_organica)}${card(d.regimento)}</div>
    ${d.secoes.map((sec) => `<div class="panel"><h3>${esc(sec.titulo)}</h3>
      <ul>${sec.itens.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>
      ${sec.links ? `<p>${sec.links.map((l) => ancora(l.url, l.rotulo + " ↗")).join(" · ")}</p>` : ""}
      </div>`).join("")}
    <p class="note">${esc(d.fonte)}</p>
  </section>`;
}


// ---------- Comparador ----------
function producaoTipo(v, tipo) {
  return v.producao.filter((p) => p.tipo === tipo).reduce((a, p) => a + p.total, 0);
}
function producaoAno(v, ano) {
  return v.producao.filter((p) => p.ano === ano).reduce((a, p) => a + p.total, 0);
}

function comparar() {
  if (!dados.vereadores) return secaoIndisponivel("vereadores");
  const titulares = dados.vereadores.filter((v) => v.titular);
  const opcoes = (sel) => titulares.map((v) =>
    `<option value="${esc(v.id)}"${v.id === sel ? " selected" : ""}>${esc(titulo(v.nome_parlamentar))}</option>`).join("");
  const a = titulares.find((v) => v.nome_parlamentar.includes("JULIANA")) || titulares[0];
  const b = titulares.find((v) => v.nome_parlamentar.includes("CELMA")) || titulares[1];
  return `<section>
    <div class="sec-head"><h2>Comparar vereadores</h2>
      <span class="hint">lado a lado, sem veredito</span></div>
    <div class="vs">
      <div><label for="cmp-a">Vereador A</label><select id="cmp-a">${opcoes(a.id)}</select></div>
      <div class="x" aria-hidden="true">×</div>
      <div><label for="cmp-b">Vereador B</label><select id="cmp-b">${opcoes(b.id)}</select></div>
    </div><div id="cmp-resultado"></div>
    <p class="note">Indicação não é lei: compare os tipos, não só o total.
    ${esc(dados.resumo?.recorte_presenca || "")}</p>
  </section>`;
}


function desenharComparacao() {
  const titulares = dados.vereadores.filter((v) => v.titular);
  const A = titulares.find((v) => v.id === Number(el("cmp-a").value));
  const B = titulares.find((v) => v.id === Number(el("cmp-b").value));
  const linhas = [
    ["Autorias 2025–2026 (próprias + coautorias)", A.total_materias, B.total_materias],
    ["Indicação", producaoTipo(A, "Indicação"), producaoTipo(B, "Indicação")],
    ["Projeto de Lei Ordinária", producaoTipo(A, "Projeto de Lei Ordinária"), producaoTipo(B, "Projeto de Lei Ordinária")],
    ["Requerimento", producaoTipo(A, "Requerimento"), producaoTipo(B, "Requerimento")],
    ["Moção", producaoTipo(A, "Moção"), producaoTipo(B, "Moção")],
    ["Projeto de Decreto Legislativo", producaoTipo(A, "Projeto de Decreto Legislativo"), producaoTipo(B, "Projeto de Decreto Legislativo")],
    [`Presença (% de ${A.presenca.total_sessoes} sessões com lista)`,
      fmtPct(A.presenca), fmtPct(B.presenca)],
    ["Autorias em 2025", producaoAno(A, 2025), producaoAno(B, 2025)],
    ["Autorias em 2026", producaoAno(A, 2026), producaoAno(B, 2026)],
  ];
  const cab = (v) => `<div class="cell"><span class="who">${esc(titulo(v.nome_parlamentar))}
    <small>${esc(v.partido_sigla || "")} · ${v.votos_recebidos ?? "—"} votos em 2024</small></span></div>`;
  el("cmp-resultado").innerHTML = `<div class="cmp">
    <div class="crow">${cab(A)}${cab(B)}</div>
    ${linhas.map(([rotulo, va, vb]) => {
      const na = parseFloat(String(va).replace(",", ".")) || 0;
      const nb = parseFloat(String(vb).replace(",", ".")) || 0;
      const max = Math.max(na, nb);
      return `<div class="crow"><div class="lab">${esc(rotulo)}</div>
        <div class="cell"><span class="big">${esc(va ?? "—")}</span>${barraSvg(na, max)}</div>
        <div class="cell"><span class="big">${esc(vb ?? "—")}</span>${barraSvg(nb, max)}</div></div>`;
    }).join("")}
    </div>
    <p class="note">Presença: ${esc(titulo(A.nome_parlamentar))} presente em ${A.presenca.presentes} de
    ${A.presenca.total_sessoes}; ${esc(titulo(B.nome_parlamentar))} em ${B.presenca.presentes} de
    ${B.presenca.total_sessoes} sessões com lista.</p>`;
}


// ---------- Perfis (página própria via #vereador/ID e #licitacao/...) ----------
const fotoVereador = (v, classe) => fotoLocal(v.foto_tse2024)
  ? `<img class="${classe}" src="${esc(fotoLocal(v.foto_tse2024))}" alt="Foto oficial de candidatura de ${esc(titulo(v.nome_parlamentar))} (TSE 2024)" loading="lazy" width="161" height="225">`
  : "";
const textoLimpo = (html) => {
  const t = document.createElement("textarea");
  t.innerHTML = String(html || "").replace(/<[^>]*>/g, " ");
  return t.value.replace(/\s+/g, " ").trim();
};

function perfilVereador(id) {
  const v = (dados.vereadores || []).find((x) => x.id === Number(id));
  if (!v) return `<div class="cartao"><h2>Vereador não encontrado</h2>
    <p><a href="#vereadores">Voltar para a lista</a></p></div>`;
  const porTipo = {};
  for (const p of v.producao) porTipo[p.tipo] = (porTipo[p.tipo] || 0) + p.total;
  const tipos = Object.entries(porTipo).sort((a, b) => b[1] - a[1]);
  const max = tipos[0]?.[1] || 1;
  const recentes = (dados.materias || []).filter((m) =>
    m.autores.some((a) => norm(a) === norm(v.nome_parlamentar) ||
      norm(a) === norm(v.nome_completo))).slice(0, 8);
  return `<a class="back" href="#vereadores">← Todos os vereadores</a>
  <section>
    <div class="profile-head">${avatar(v)}
      <div><h2>${esc(titulo(v.nome_parlamentar))}${v.titular ? "" : '<span class="tag">suplente</span>'}</h2>
      <span class="party">${esc(titulo(v.nome_completo || ""))} · ${esc(v.partido_sigla || "sem partido")}</span></div>
    </div>
    ${v.biografia ? `<p class="note">${esc(textoLimpo(v.biografia))}</p>` : ""}
    <div class="kv">
      <div><b data-count="${esc(v.total_materias)}">${esc(v.total_materias)}</b><span>${ROTULO_AUTORIAS}</span></div>
      <div><b>${fmtPct(v.presenca)}</b><span>presença (${v.presenca.presentes} de ${v.presenca.total_sessoes} sessões com lista${v.titular ? "" : "; suplente só é convocado quando um titular se afasta"})</span></div>
      <div><b data-count="${esc(v.votos_recebidos ?? 0)}">${esc(v.votos_recebidos ?? "—")}</b><span>votos em 2024 (TSE)</span></div>
      <div><b>${producaoAno(v, 2025)} → ${producaoAno(v, 2026)}</b><span>autorias por ano (soma = ${v.total_materias} no período)</span></div>
    </div>
    <div class="panel"><h3>Produção por tipo</h3>
      <div class="typebars">${tipos.map(([tipo, n]) => `<div class="typebar">
        <span class="t">${esc(tipo)}</span>${barraSvg(n, max)}<span class="n">${n}</span></div>`).join("")}</div>
      <p class="muted">${esc(dados.resumo?.recorte_presenca || "")}</p></div>
    <div class="panel"><h3>Contato oficial</h3>
      <p>${v.profissao ? `Profissão: ${esc(v.profissao)}<br>` : ""}
      ${v.email ? `Contato da assessoria parlamentar da Câmara: ${esc(v.email)}<br>` : ""}
      ${ancora(`https://sapl.lavrinhas.sp.leg.br/parlamentar/${v.id}`, "Ficha no SAPL ↗")}</p>
      <p class="muted">Foto e votos de 2024: TSE (foto oficial de candidatura).</p></div>
    <div class="sec-head"><h2>Matérias recentes</h2>
      <span class="hint">as ${recentes.length} mais recentes das ${v.total_materias} ${ROTULO_AUTORIAS} de ${esc(titulo(v.nome_parlamentar))}</span></div>
    ${recentes.length ? recentes.map((m) => `<article class="item">
        <div class="meta"><span class="chip">${esc(m.tipo_descricao || "Matéria")} nº ${esc(m.numero)}/${esc(m.ano)}</span>
          <span>${esc(m.data_apresentacao || "")}</span></div>
        <p class="pop-title">${esc(m.titulo_popular)}</p>
        <p>${ancora(m.link_oficial, "Documento oficial ↗")}</p></article>`).join("")
      : "<div class=\"empty\">Nenhuma matéria encontrada com esse nome de autor.</div>"}
  </section>`;
}


function perfilLicitacao(controle) {
  const l = (dados.licitacoes || []).find((x) => x.numero_controle_pncp === controle);
  if (!l) return `<div class="cartao"><h2>Licitação não encontrada</h2>
    <p><a href="#licitacoes">Voltar para a lista</a></p></div>`;
  const pncp = `https://pncp.gov.br/app/editais/45200029000155/${l.ano}/${l.sequencial}`;
  return `<a class="back" href="#licitacoes">← Todas as licitações</a>
  <section>
    <div class="meta"><span class="chip">${esc(l.modalidade)} nº ${esc(l.numero)}/${esc(l.ano)}</span>
      <span class="muted">publicado no PNCP em ${esc(l.data_publicacao)}${l.situacao ? ` · ${esc(l.situacao)}` : ""}</span></div>
    <h2 class="pop-title">${esc(l.titulo_popular)}</h2>
    <div class="oficial-box"><span class="lab">Como está escrito no PNCP (objeto oficial)</span>
      <p>${esc(l.objeto)}</p>
      <p class="muted">Nº de controle PNCP: ${esc(l.numero_controle_pncp)}</p></div>
    <div class="counters" id="lic-counters">
      <div class="counter"><div class="num" data-count="${esc(l.valor_estimado || 0)}" data-fmt="brl">${brl(l.valor_estimado)}</div>
        <div class="lab">valor estimado total</div></div>
      <div class="counter"><div class="num">—</div>
        <div class="lab">valor homologado não publicado nos campos do PNCP</div></div>
      <div class="counter"><div class="num" data-count="${esc(l.itens.length)}">${esc(l.itens.length)}</div>
        <div class="lab">itens</div></div>
      <div class="counter"><div class="num" data-count="${(l.vencedores || []).length}">${(l.vencedores || []).length}</div>
        <div class="lab">empresa(s) vencedora(s) nos documentos oficiais</div></div>
    </div>
    <div class="btn-row">
      ${ancora(l.link_processo, "Processo no portal da Prefeitura ↗")}
      ${ancora(pncp, "Ver no PNCP ↗")}
    </div>
    <div class="alert"><h3>Quem venceu</h3>
      ${blocoVencedores(l)}</div>
    ${blocoArquivos(l)}
    <div class="sec-head"><h2>Quanto foi para cada coisa</h2>
      <span class="hint">valores estimados por item</span></div>
    ${l.itens.length > 8 ? `<div class="filtros"><div><label for="busca-item">Buscar item</label>
      <input id="busca-item" type="search" placeholder="Ex.: ovo, leite, pneu…"></div></div>` : ""}
    <div id="lista-itens"></div>
    <p class="note">Fonte: PNCP (Prefeitura de Lavrinhas). Valores estimados,
    não o valor final pago.</p>
  </section>`;
}

function ligarPerfilLicitacao(controle) {
  const l = (dados.licitacoes || []).find((x) => x.numero_controle_pncp === controle);
  if (!l) return;
  const desenhar = () => {
    const q = norm(el("busca-item")?.value.trim() || "");
    const itens = [...l.itens]
      .filter((it) => !q || norm(it.descricao).includes(q))
      .sort((a, b) => (b.valor_total || 0) - (a.valor_total || 0));
    const maior = Math.max(...itens.map((it) => it.valor_total || 0), 1);
    listaPaginada("lista-itens", itens, (it) => `
      <article class="item lic-item">
        <div><p class="pop-title">${esc(it.descricao)}</p>
          <p class="authors">${esc(it.quantidade ?? "—")} ${esc(it.unidade || "")} ·
          estimado ${brl(it.valor_unitario_estimado)}/unidade</p></div>
        <div class="valor"><b>${brl(it.valor_total)}</b>
          <span>total estimado${l.valor_estimado && it.valor_total != null
            ? ` · ${(100 * it.valor_total / l.valor_estimado).toFixed(1).replace(".", ",")}% do total` : ""}</span></div>
        ${barraSvg(it.valor_total || 0, maior)}
      </article>`);
  };
  const busca = el("busca-item");
  if (busca) busca.addEventListener("input", desenhar);
  desenhar();
}

const PAGINAS = { home, vereadores, materias, leis, licitacoes, sessao, fontes, mapa, "lei-organica": leiOrganica, comparar };
const LIGACOES = {
  home: () => {
    const btn = el("btn-resumo-sessao");
    if (btn) btn.addEventListener("click", () => navegar("sessao"));
    document.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => navegar(b.dataset.goto)));
    // Pop-up do partido expande no lugar (hover/foco ou toque na legenda e
    // nas cadeiras), com foto e link de cada vereador; clique na legenda
    // já aberta fecha. Cadeira continua abrindo o perfil.
    const mostrarPartido = (sigla) => {
      const partido = PARTIDOS.find((p) => p.sigla === sigla);
      if (!partido) return;
      document.querySelectorAll("[data-partido]").forEach((b) =>
        b.setAttribute("aria-pressed", b.dataset.partido === sigla ? "true" : "false"));
      const membros = dados.vereadores
        .filter((v) => (v.partido_sigla || "").toUpperCase() === sigla)
        .sort((a, b) => (b.titular - a.titular) || ((b.votos_recebidos || 0) - (a.votos_recebidos || 0)));
      const nTit = membros.filter((v) => v.titular).length;
      el("party-pop").innerHTML = `<div class="party-pop">
        <h3><span class="dot cor-${partido.cor.slice(1)}"></span>${esc(partido.curto)}</h3>
        <p class="sub">${esc(partido.nome)} · ${nTit} cadeira${nTit === 1 ? "" : "s"} de ${dados.vereadores.filter((v) => v.titular).length} · posição na escala: ${esc(partido.nota)}</p>
        <div class="people">${membros.map((v) => `
          <a class="person" href="#vereador/${encodeURIComponent(v.id)}">${avatar(v)}
            <span><b>${esc(titulo(v.nome_parlamentar))}${v.titular ? "" : " (suplente, fora do hemiciclo)"}</b>
            <span>${v.total_materias} ${ROTULO_AUTORIAS} · ${fmtPct(v.presenca)} de presença (${esc(v.presenca.presentes)}/${esc(v.presenca.total_sessoes)}) · ${v.votos_recebidos ?? "—"} votos em 2024</span></span></a>`).join("")}
        </div></div>`;
    };
    document.querySelectorAll("[data-partido]").forEach((btnP) => {
      btnP.addEventListener("mouseenter", () => mostrarPartido(btnP.dataset.partido));
      btnP.addEventListener("focus", () => mostrarPartido(btnP.dataset.partido));
      btnP.addEventListener("click", () => {
        if (btnP.getAttribute("aria-pressed") === "true" && el("party-pop").innerHTML) {
          btnP.setAttribute("aria-pressed", "false");
          el("party-pop").innerHTML = "";
          return;
        }
        mostrarPartido(btnP.dataset.partido);
      });
    });
    document.querySelectorAll("[data-partido-cadeira]").forEach((cadeira) => {
      cadeira.addEventListener("mouseenter", () => mostrarPartido(cadeira.dataset.partidoCadeira));
      cadeira.addEventListener("focus", () => mostrarPartido(cadeira.dataset.partidoCadeira));
    });
    animarContadores();
  },
  materias: () => {
    ligarSeg();
    el("busca-materia").addEventListener("input", filtrarMaterias);
    el("ano-materia").addEventListener("change", filtrarMaterias);
    filtrarMaterias();
  },
  leis: () => {
    ligarSeg();
    el("busca-lei").addEventListener("input", filtrarLeis);
    el("ano-lei").addEventListener("change", filtrarLeis);
    filtrarLeis();
  },
  mapa: ligarMapa,
  comparar: () => {
    el("cmp-a").addEventListener("change", desenharComparacao);
    el("cmp-b").addEventListener("change", desenharComparacao);
    desenharComparacao();
  },
  licitacoes: () => {
    el("busca-licitacao").addEventListener("input", filtrarLicitacoes);
    el("ano-licitacao").addEventListener("change", filtrarLicitacoes);
    el("ordem-licitacao").addEventListener("change", filtrarLicitacoes);
    filtrarLicitacoes();
    animarContadores();
  },
};

const ABA_DA_ROTA = { leis: "materias", sessao: "home", vereador: "vereadores", licitacao: "licitacoes" };
// Histórico real: cada aba/perfil é uma entrada com URL (#aba, #vereador/12).
// Voltar/avançar restauram rota e estado (buscas, filtros, comparador,
// bairro do mapa e rolagem) daquela entrada.
let entradaAtual = 0;
const estadoEntradas = new Map();
function capturarEstado() {
  const campos = {};
  document.querySelectorAll("#conteudo input, #conteudo select").forEach((c) => {
    if (c.id) campos[c.id] = c.value;
  });
  return { campos, bairro: bairroSelecionado, rolagem: window.scrollY };
}
function restaurarEstado(estado) {
  if (!estado) return;
  if (estado.bairro) bairroSelecionado = estado.bairro;
  for (const [id, valor] of Object.entries(estado.campos || {})) {
    const campo = el(id);
    if (campo && campo.value !== valor) {
      campo.value = valor;
      campo.dispatchEvent(new Event(campo.tagName === "SELECT" ? "change" : "input",
        { bubbles: true }));
    }
  }
  if (estado.rolagem) window.scrollTo(0, estado.rolagem);
}
function navegar(rota) {
  const destino = "#" + String(rota).replace(/^#/, "");
  if (location.hash === destino) { rotear(); return; }
  estadoEntradas.set(entradaAtual, capturarEstado());
  entradaAtual += 1;
  history.pushState({ entrada: entradaAtual }, "", destino);
  rotear();
}
function mostrar(aba, parametro) {
  fecharDrawer();
  const abaNav = ABA_DA_ROTA[aba] || aba;
  document.querySelectorAll("#abas button").forEach((b) => {
    const ativa = b.dataset.aba === abaNav;
    b.classList.toggle("ativo", ativa);
    b.setAttribute("aria-selected", ativa ? "true" : "false");
    if (ativa) b.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  const conteudo = el("conteudo");
  conteudo.classList.add("trocando");
  const faltando = (DADOS_DA_ROTA[aba] || []).filter((n) => pendentes.has(n) && !dados[n]);
  if (faltando.length) {
    conteudo.innerHTML = esqueletoSecao();
    requestAnimationFrame(() => conteudo.classList.remove("trocando"));
    return;
  }
  if (aba === "vereador") {
    conteudo.innerHTML = perfilVereador(parametro);
    animarContadores();
  } else if (aba === "licitacao") {
    conteudo.innerHTML = perfilLicitacao(parametro);
    ligarPerfilLicitacao(parametro);
    animarContadores();
  } else {
    conteudo.innerHTML = PAGINAS[aba]();
    if (LIGACOES[aba]) LIGACOES[aba]();
  }
  prepararReveals(conteudo);
  conteudo.classList.remove("trocando", "pagina-entra");
  void conteudo.offsetWidth; // reinicia a animação de entrada da rota
  conteudo.classList.add("pagina-entra");
}

// Deep link por hash: #mapa, #vereador/12, #licitacao/<controle PNCP>...
function rotear() {
  const bruto = location.hash.replace(/^#/, "");
  const [aba, ...resto] = bruto.split("/");
  const parametro = resto.length ? decodeURIComponent(resto.join("/")) : null;
  if (aba === "vereador" || aba === "licitacao") mostrar(aba, parametro);
  else mostrar(PAGINAS[aba] ? aba : "home");
  restaurarEstado(estadoEntradas.get(entradaAtual));
}
window.addEventListener("popstate", (e) => {
  estadoEntradas.set(entradaAtual, capturarEstado());
  entradaAtual = e.state?.entrada ?? 0;
  rotear();
});
// Links internos (#...) viram navegação com histórico, sem recarregar.
document.addEventListener("click", (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const destino = a.getAttribute("href").slice(1);
  if (!destino) return;
  e.preventDefault();
  navegar(destino);
});
document.querySelectorAll("#abas button").forEach((b) =>
  b.addEventListener("click", () => navegar(b.dataset.aba)));
if (!location.hash) history.replaceState({ entrada: 0 }, "", "#home");
else history.replaceState({ entrada: 0 }, "", location.hash);
carregar().catch((e) => {
  el("conteudo").innerHTML =
    "<p>Não foi possível carregar os dados. Rode o coletor e o exportador (ver README).</p>";
  console.error(e);
});

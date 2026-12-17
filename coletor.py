#!/usr/bin/env python3
"""Coletor do PROMETEU Lavrinhas.

Baixa dados públicos do SAPL da Câmara de Lavrinhas e do PNCP
(contratações da Prefeitura) e grava em SQLite local.

Só biblioteca padrão (urllib + sqlite3): zero dependência.
Uso:  python3 coletor.py [--db dados/prometeu.db] [--sem-pncp] [--sem-sapl]

Regras de respeito às fontes:
- pausa entre chamadas, retry com backoff exponencial;
- HTTP 429 = para na hora (não insiste);
- User-Agent identificado.
"""
import argparse
import html
import io
import json
import re
import shutil
import subprocess
import zipfile
import sqlite3
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SAPL = "https://sapl.lavrinhas.sp.leg.br/api"
PNCP_CONSULTA = "https://pncp.gov.br/api/consulta/v1"
PNCP_API = "https://pncp.gov.br/api/pncp/v1"
CNPJ_PREFEITURA = "45200029000155"
ANOS_MATERIAS = (2025, 2026)
ANOS_PNCP = (2024, 2025, 2026)
MODALIDADES_PNCP = (7, 8)  # 7 = pregão presencial, 8 = dispensa
UA = "PROMETEU-Lavrinhas-coletor/1.0 (transparencia municipal; coleta 1x/dia)"
# Limites anti-DoS/SSRF: resposta e documento têm teto de tamanho e o
# download de arquivo só aceita https do próprio PNCP (a URL vem da API,
# ou seja, é dado externo — nunca confiar nela sem validar).
MAX_JSON_BYTES = 20 * 1024 * 1024
MAX_DOC_BYTES = 25 * 1024 * 1024
MAX_TEXTO_CHARS = 2_000_000
HOSTS_DOCUMENTO = {"pncp.gov.br"}


def _ler_limitado(resposta, limite):
    dados = resposta.read(limite + 1)
    if len(dados) > limite:
        raise ValueError(f"resposta maior que {limite} bytes; descartada")
    return dados


def url_documento_permitida(url):
    try:
        u = urllib.parse.urlparse(str(url or ""))
    except ValueError:
        return False
    return u.scheme == "https" and (u.hostname or "") in HOSTS_DOCUMENTO


class _RedirectHttps(urllib.request.HTTPRedirectHandler):
    """Redirect só para https (nunca rebaixa nem troca de esquema)."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlparse(newurl).scheme != "https":
            raise ValueError(f"redirect não-https recusado: {newurl}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_ABRIDOR = urllib.request.build_opener(_RedirectHttps)


class LimiteAtingido(Exception):
    """HTTP 429: parar de chamar a fonte nesta rodada."""


def http_get_json(url, pausa=0.4, tentativas=4):
    ultimo_erro = None
    for i in range(tentativas):
        try:
            req = urllib.request.Request(
                url, headers={"Accept": "application/json", "User-Agent": UA}
            )
            with _ABRIDOR.open(req, timeout=90) as r:
                corpo = _ler_limitado(r, MAX_JSON_BYTES)
            time.sleep(pausa)
            if not corpo.strip():
                return None
            return json.loads(corpo)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                raise LimiteAtingido(f"429 em {url}") from e
            if e.code in (400, 404, 422):
                raise
            ultimo_erro = e
        except Exception as e:  # conexão fechada, timeout etc. (SAPL faz isso)
            ultimo_erro = e
        espera = 2 ** i * 2
        print(f"  retry em {espera}s ({ultimo_erro})", file=sys.stderr)
        time.sleep(espera)
    raise RuntimeError(f"falhou após {tentativas} tentativas: {url}: {ultimo_erro}")


def sapl_todos(caminho, params=None):
    """Pagina um endpoint do SAPL até acabar. Retorna lista de dicts."""
    params = dict(params or {})
    params.setdefault("page_size", 100)
    itens, pagina = [], 1
    while True:
        params["page"] = pagina
        url = f"{SAPL}/{caminho}/?" + urllib.parse.urlencode(params)
        d = http_get_json(url)
        if not d:
            break
        resultados = d.get("results", []) if isinstance(d, dict) else d
        if not resultados:
            break
        itens.extend(resultados)
        pag = d.get("pagination", {}) if isinstance(d, dict) else {}
        total_paginas = pag.get("total_pages") or pag.get("num_pages")
        if total_paginas and pagina >= total_paginas:
            break
        if len(resultados) < params["page_size"] and not total_paginas:
            break
        pagina += 1
        if pagina > 200:  # trava de segurança
            break
    return itens


SCHEMA = """
CREATE TABLE IF NOT EXISTS coletas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fonte TEXT NOT NULL,
    iniciada_em TEXT NOT NULL,
    terminada_em TEXT,
    status TEXT NOT NULL,
    detalhe TEXT
);
CREATE TABLE IF NOT EXISTS vereadores (
    id INTEGER PRIMARY KEY,               -- id no SAPL
    nome_parlamentar TEXT,
    nome_completo TEXT,
    ativo INTEGER,
    titular INTEGER,                      -- mandato atual
    votos_recebidos INTEGER,
    partido_sigla TEXT,
    partido_nome TEXT,
    profissao TEXT,
    email TEXT,
    biografia TEXT,
    fotografia TEXT
);
CREATE TABLE IF NOT EXISTS materias (
    id INTEGER PRIMARY KEY,
    tipo_sigla TEXT,
    tipo_descricao TEXT,
    numero INTEGER,
    ano INTEGER,
    ementa TEXT,
    data_apresentacao TEXT,
    em_tramitacao INTEGER,
    texto_original TEXT,
    link_oficial TEXT
);
CREATE TABLE IF NOT EXISTS autorias (
    materia_id INTEGER NOT NULL,
    autor_nome TEXT NOT NULL,
    vereador_id INTEGER,                  -- NULL se autor não é vereador atual
    primeiro_autor INTEGER,
    PRIMARY KEY (materia_id, autor_nome)
);
CREATE TABLE IF NOT EXISTS sessoes (
    id INTEGER PRIMARY KEY,
    numero INTEGER,
    tipo INTEGER,
    data_inicio TEXT,
    hora_inicio TEXT,
    url_video TEXT,
    url_pauta TEXT,
    url_ata TEXT,
    rotulo TEXT
);
CREATE TABLE IF NOT EXISTS presencas (
    sessao_id INTEGER NOT NULL,
    vereador_id INTEGER NOT NULL,
    PRIMARY KEY (sessao_id, vereador_id)
);
CREATE TABLE IF NOT EXISTS votacoes (
    id INTEGER PRIMARY KEY,
    materia_id INTEGER,
    sessao_id INTEGER,
    votos_sim INTEGER,
    votos_nao INTEGER,
    abstencoes INTEGER,
    resultado TEXT,
    data_hora TEXT
);
CREATE TABLE IF NOT EXISTS normas (
    id INTEGER PRIMARY KEY,
    tipo TEXT,
    numero TEXT,
    ano INTEGER,
    ementa TEXT,
    data TEXT,
    texto_integral TEXT,
    link_oficial TEXT
);
CREATE TABLE IF NOT EXISTS licitacoes (
    numero_controle_pncp TEXT PRIMARY KEY,
    modalidade TEXT,
    numero TEXT,
    ano INTEGER,
    sequencial INTEGER,
    objeto TEXT,
    valor_estimado REAL,
    valor_homologado REAL,
    data_publicacao TEXT,
    situacao TEXT,
    link_processo TEXT
);
CREATE TABLE IF NOT EXISTS licitacao_arquivos (
    numero_controle_pncp TEXT NOT NULL,
    sequencial_documento INTEGER NOT NULL,
    titulo TEXT,
    tipo TEXT,
    url TEXT,
    PRIMARY KEY (numero_controle_pncp, sequencial_documento)
);
CREATE TABLE IF NOT EXISTS licitacao_vencedores (
    numero_controle_pncp TEXT NOT NULL,
    cnpj TEXT NOT NULL,
    nome TEXT,
    lotes INTEGER,
    valor_documento REAL,
    documento_titulo TEXT,
    documento_url TEXT,
    PRIMARY KEY (numero_controle_pncp, cnpj)
);
CREATE TABLE IF NOT EXISTS licitacao_itens (
    numero_controle_pncp TEXT NOT NULL,
    numero_item INTEGER NOT NULL,
    descricao TEXT,
    quantidade REAL,
    unidade TEXT,
    valor_unitario_estimado REAL,
    valor_total REAL,
    PRIMARY KEY (numero_controle_pncp, numero_item)
);
"""


def normalizar(texto):
    texto = unicodedata.normalize("NFKD", texto or "")
    texto = "".join(c for c in texto if not unicodedata.combining(c))
    return " ".join(texto.upper().split())


def registrar_coleta(db, fonte, status, detalhe, inicio):
    db.execute(
        "INSERT INTO coletas (fonte, iniciada_em, terminada_em, status, detalhe)"
        " VALUES (?,?,?,?,?)",
        (fonte, inicio, datetime.now(timezone.utc).isoformat(), status, detalhe),
    )
    db.commit()


def coletar_sapl(db):
    inicio = datetime.now(timezone.utc).isoformat()
    contagens = {}
    try:
        partidos = {p["id"]: p for p in sapl_todos("parlamentares/partido")}
        parlamentares = sapl_todos("parlamentares/parlamentar")
        filiacoes = sapl_todos("parlamentares/filiacao")
        mandatos = sapl_todos("parlamentares/mandato")
        # filiação vigente mais recente por parlamentar
        fil_atual = {}
        for f in filiacoes:
            if f.get("data_desfiliacao"):
                continue
            pid = f["parlamentar"]
            if pid not in fil_atual or (f.get("data") or "") > (fil_atual[pid].get("data") or ""):
                fil_atual[pid] = f
        # mandato da legislatura atual (maior data de início)
        mandato_atual = {}
        for m in mandatos:
            pid = m["parlamentar"]
            if pid not in mandato_atual or (m.get("data_inicio_mandato") or "") > (
                mandato_atual[pid].get("data_inicio_mandato") or ""
            ):
                mandato_atual[pid] = m
        db.execute("DELETE FROM vereadores")
        for p in parlamentares:
            man_atual = mandato_atual.get(p["id"], {})
            if (man_atual.get("data_inicio_mandato") or "") < "2025-01-01":
                continue  # sem mandato na legislatura atual
            fil = fil_atual.get(p["id"])
            partido = partidos.get(fil["partido"], {}) if fil else {}
            man = mandato_atual.get(p["id"], {})
            db.execute(
                "INSERT OR REPLACE INTO vereadores VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    p["id"], p.get("nome_parlamentar"), p.get("nome_completo"),
                    1, 1 if man.get("titular") else 0, man.get("votos_recebidos"),
                    partido.get("sigla"), partido.get("nome"), p.get("profissao"),
                    p.get("email"), p.get("biografia"), p.get("fotografia"),
                ),
            )
        contagens["vereadores"] = db.execute("SELECT COUNT(*) FROM vereadores").fetchone()[0]
        db.commit(); print("  vereadores:", contagens["vereadores"], flush=True)

        tipos = {t["id"]: t for t in sapl_todos("materia/tipomaterialegislativa")}
        materias = []
        for ano in ANOS_MATERIAS:
            materias += sapl_todos("materia/materialegislativa", {"ano": ano})
        db.execute("DELETE FROM materias")
        for m in materias:
            tipo = tipos.get(m.get("tipo"), {})
            db.execute(
                "INSERT OR REPLACE INTO materias VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    m["id"], tipo.get("sigla"), tipo.get("descricao"), m.get("numero"),
                    m.get("ano"), m.get("ementa"), m.get("data_apresentacao"),
                    1 if m.get("em_tramitacao") else 0, m.get("texto_original"),
                    f"https://sapl.lavrinhas.sp.leg.br/materia/{m['id']}",
                ),
            )
        contagens["materias"] = len(materias)
        db.commit(); print("  materias:", len(materias), flush=True)
        ids_materias = {m["id"] for m in materias}

        autores = {a["id"]: a for a in sapl_todos("base/autor")}
        vereador_por_nome = {
            normalizar(r[1]): r[0]
            for r in db.execute("SELECT id, nome_parlamentar FROM vereadores")
        }
        # autorias vêm no payload da matéria (lista de ids de autor);
        # evita paginar o endpoint de autoria inteiro (3.667 registros)
        db.execute("DELETE FROM autorias")
        n_aut = 0
        for m in materias:
            for pos, autor_id in enumerate(m.get("autores") or []):
                autor = autores.get(autor_id, {})
                nome = autor.get("nome") or autor.get("__str__") or ""
                if not nome:
                    continue
                db.execute(
                    "INSERT OR IGNORE INTO autorias VALUES (?,?,?,?)",
                    (m["id"], nome, vereador_por_nome.get(normalizar(nome)),
                     1 if pos == 0 else 0),
                )
                n_aut += 1
        contagens["autorias"] = n_aut
        db.commit(); print("  autorias:", n_aut, flush=True)

        sessoes = sapl_todos("sessao/sessaoplenaria")
        db.execute("DELETE FROM sessoes")
        for s in sessoes:
            db.execute(
                "INSERT OR REPLACE INTO sessoes VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    s["id"], s.get("numero"), s.get("tipo"), s.get("data_inicio"),
                    s.get("hora_inicio"), s.get("url_video"), s.get("upload_pauta"),
                    s.get("upload_ata"), s.get("__str__"),
                ),
            )
        contagens["sessoes"] = len(sessoes)
        db.commit(); print("  sessoes:", len(sessoes), flush=True)

        presencas = sapl_todos("sessao/presencaordemdia")
        db.execute("DELETE FROM presencas")
        for pr in presencas:
            db.execute(
                "INSERT OR IGNORE INTO presencas VALUES (?,?)",
                (pr["sessao_plenaria"], pr["parlamentar"]),
            )
        contagens["presencas"] = db.execute("SELECT COUNT(*) FROM presencas").fetchone()[0]
        db.commit(); print("  presencas:", contagens["presencas"], flush=True)

        ordem_sessao = {o["id"]: o["sessao_plenaria"]
                        for o in sapl_todos("sessao/ordemdia")}
        votacoes = sapl_todos("sessao/registrovotacao")
        db.execute("DELETE FROM votacoes")
        for v in votacoes:
            db.execute(
                "INSERT OR REPLACE INTO votacoes VALUES (?,?,?,?,?,?,?,?)",
                (
                    v["id"], v.get("materia"), ordem_sessao.get(v.get("ordem")),
                    v.get("numero_votos_sim"), v.get("numero_votos_nao"),
                    v.get("numero_abstencoes"), v.get("observacao"), v.get("data_hora"),
                ),
            )
        contagens["votacoes"] = len(votacoes)
        db.commit(); print("  votacoes:", len(votacoes), flush=True)

        normas = []
        for ano in ANOS_MATERIAS:
            normas += sapl_todos("norma/normajuridica", {"ano": ano})
        db.execute("DELETE FROM normas")
        for n in normas:
            db.execute(
                "INSERT OR REPLACE INTO normas VALUES (?,?,?,?,?,?,?,?)",
                (
                    n["id"], n.get("tipo__str__") or (str(n["tipo"]) if n.get("tipo") else None),
                    str(n.get("numero")), n.get("ano"), n.get("ementa"),
                    n.get("data"), n.get("texto_integral"),
                    f"https://sapl.lavrinhas.sp.leg.br/norma/{n['id']}",
                ),
            )
        contagens["normas"] = len(normas)
        db.commit(); print("  normas:", len(normas), flush=True)
        db.commit()
        registrar_coleta(db, "SAPL Câmara de Lavrinhas", "ok", json.dumps(contagens), inicio)
    except LimiteAtingido as e:
        db.commit()
        registrar_coleta(db, "SAPL Câmara de Lavrinhas", "limite_429", str(e), inicio)
        raise
    return contagens



# --- Arquivos/documentos do PNCP: vencedor documental ---
# Os campos estruturados do PNCP não trazem vencedor/homologado para a
# Prefeitura, mas os documentos anexados (adjudicação, ratificação,
# homologação) frequentemente trazem empresa + CNPJ. Extração conservadora:
# só afirma vencedor quando o documento diz, com link para o documento.
_CNPJ_RE = r"\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}"
_CNPJ_PREFEITURA_FMT = "45.200.029/0001-55"


def _sem_acento(texto):
    return "".join(c for c in unicodedata.normalize("NFD", (texto or "").lower())
                   if unicodedata.category(c) != "Mn")


def texto_documento(dados_bytes):
    """Texto de PDF (via pdftotext, se houver) ou DOCX (zip+xml). '' se não der."""
    if dados_bytes[:4] == b"%PDF":
        exe = shutil.which("pdftotext")
        if not exe:
            return ""
        try:
            r = subprocess.run([exe, "-layout", "-", "-"], input=dados_bytes,
                               capture_output=True, timeout=120)
            return r.stdout.decode("utf-8", "ignore")[:MAX_TEXTO_CHARS]
        except Exception:
            return ""
    if zipfile.is_zipfile(io.BytesIO(dados_bytes)):
        try:
            z = zipfile.ZipFile(io.BytesIO(dados_bytes))
            info = z.getinfo("word/document.xml")
            if info.file_size > 10 * 1024 * 1024:  # zip bomb
                return ""
            x = z.read("word/document.xml").decode("utf-8", "ignore")
            x = re.sub(r"</w:p>", "\n", x)
            return html.unescape(re.sub(r"<[^>]+>", " ", x))[:MAX_TEXTO_CHARS]
        except Exception:
            return ""
    return ""  # .doc antigo, imagem escaneada etc.: sem texto, só o link


def extrair_vencedores(titulo, texto):
    """Vencedores declarados num documento oficial. Lista de dicts.

    Não soma valores de relatório de adjudicação: a coluna de valor mistura
    preço unitário e total conforme o lote. Valor só quando o documento
    declara um valor único (ratificação de dispensa).
    """
    tn = _sem_acento(titulo)
    if not any(k in tn for k in ("adjudic", "ratific", "homolog", "contrato")):
        return []
    if not texto.strip():
        return []
    venc = {}
    for m in re.finditer(
            r"empresa\s+([^\n,]{3,80}?)\s*,\s*(?:inscrita|regularmente inscrita)"
            r"[^C]{0,80}?CNPJ[^0-9]{0,40}(" + _CNPJ_RE + r")", texto, re.S):
        nome = re.sub(r"\s+", " ", m.group(1)).strip(" ,")
        if m.group(2) != _CNPJ_PREFEITURA_FMT:
            venc[m.group(2)] = {"nome": nome, "cnpj": m.group(2), "lotes": 1,
                                "valor_documento": None}
    for m in re.finditer(
            r"(" + _CNPJ_RE + r")\s+([A-ZÀ-Ú][A-ZÀ-Ú0-9 .&/\-]{2,60}?)"
            r"\s+[\d.]+,\d{2}\s+Adjudicado", texto):
        cnpj = m.group(1)
        if cnpj == _CNPJ_PREFEITURA_FMT:
            continue
        nome = re.sub(r"\s+", " ", m.group(2)).strip()
        v = venc.setdefault(cnpj, {"nome": None, "cnpj": cnpj, "lotes": 0,
                                   "valor_documento": None})
        v["lotes"] += 1
        if not v["nome"] and len(nome) >= 5:
            v["nome"] = nome
    if "adjudicad" in _sem_acento(texto):
        for cnpj in set(re.findall(_CNPJ_RE, texto)) - {_CNPJ_PREFEITURA_FMT}:
            venc.setdefault(cnpj, {"nome": None, "cnpj": cnpj,
                                   "lotes": texto.count(cnpj),
                                   "valor_documento": None})
    mv = re.search(r"Valor:\s*R\$\s*([\d.]+,\d{2})", texto)
    if mv and len(venc) == 1:
        list(venc.values())[0]["valor_documento"] = float(
            mv.group(1).replace(".", "").replace(",", "."))
    return list(venc.values())


def http_get_bytes(url, pausa=1.0):
    if not url_documento_permitida(url):
        raise ValueError(f"URL de documento fora da allowlist recusada: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with _ABRIDOR.open(req, timeout=120) as r:
            if not url_documento_permitida(r.geturl()):
                raise ValueError(f"redirect de documento fora da allowlist: {r.geturl()}")
            dados = _ler_limitado(r, MAX_DOC_BYTES)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise LimiteAtingido(f"429 em {url}") from e
        raise
    time.sleep(pausa)
    return dados


def coletar_arquivos_pncp(db, licitacoes):
    """Arquivos oficiais de cada contratação + vencedor documental.

    licitacoes: lista de (numero_controle_pncp, ano, sequencial).
    Substitui as tabelas só após a coleta completa.
    """
    novos_arquivos, novos_vencedores = [], []
    for controle, ano, seq in licitacoes:
        if not (isinstance(ano, int) and isinstance(seq, int) and ano and seq):
            continue
        url = f"{PNCP_API}/orgaos/{CNPJ_PREFEITURA}/compras/{ano}/{seq}/arquivos"
        try:
            arquivos = http_get_json(url, pausa=1.0) or []
        except urllib.error.HTTPError:
            arquivos = []
        for a in arquivos:
            novos_arquivos.append((controle, a.get("sequencialDocumento"),
                                   a.get("titulo"), a.get("tipoDocumentoNome"),
                                   a.get("url")))
            titulo = a.get("titulo") or ""
            if any(k in _sem_acento(titulo)
                   for k in ("adjudic", "ratific", "homolog", "contrato")):
                try:
                    texto = texto_documento(http_get_bytes(a["url"], pausa=1.0))
                except Exception:
                    texto = ""
                for v in extrair_vencedores(titulo, texto):
                    novos_vencedores.append((controle, v["cnpj"], v["nome"],
                                            v["lotes"], v["valor_documento"],
                                            titulo, a.get("url")))
    db.execute("DELETE FROM licitacao_arquivos")
    db.execute("DELETE FROM licitacao_vencedores")
    db.executemany("INSERT OR REPLACE INTO licitacao_arquivos VALUES (?,?,?,?,?)",
                   novos_arquivos)
    db.executemany("INSERT OR REPLACE INTO licitacao_vencedores VALUES (?,?,?,?,?,?,?)",
                   novos_vencedores)
    db.commit()
    com_vencedor = len({v[0] for v in novos_vencedores})
    print(f"  arquivos PNCP: {len(novos_arquivos)}; vencedores documentais: "
          f"{len(novos_vencedores)} em {com_vencedor} contratações", flush=True)
    return {"licitacao_arquivos": len(novos_arquivos),
            "licitacao_vencedores": len(novos_vencedores),
            "licitacoes_com_vencedor_documental": com_vencedor}


def coletar_pncp(db):
    inicio = datetime.now(timezone.utc).isoformat()
    contagens = {"licitacoes": 0, "licitacao_itens": 0}
    novas_licitacoes, novos_itens = [], []
    try:
        for ano in ANOS_PNCP:
            for modalidade in MODALIDADES_PNCP:
                pagina = 1
                while True:
                    params = {
                        "dataInicial": f"{ano}0101", "dataFinal": f"{ano}1231",
                        "codigoModalidadeContratacao": modalidade,
                        "cnpj": CNPJ_PREFEITURA, "pagina": pagina, "tamanhoPagina": 50,
                    }
                    url = f"{PNCP_CONSULTA}/contratacoes/publicacao?" + urllib.parse.urlencode(params)
                    d = http_get_json(url, pausa=1.0)
                    if not d or not d.get("data"):
                        break
                    for c in d["data"]:
                        controle = c.get("numeroControlePNCP")
                        novas_licitacoes.append((
                            controle, c.get("modalidadeNome"), c.get("numeroCompra"),
                            c.get("anoCompra"), c.get("sequencialCompra"),
                            c.get("objetoCompra"), c.get("valorTotalEstimado"),
                            c.get("valorTotalHomologado"),
                            (c.get("dataPublicacaoPncp") or "")[:10],
                            c.get("situacaoCompraNome"), c.get("linkSistemaOrigem"),
                        ))
                        contagens["licitacoes"] += 1
                        # itens da contratação
                        ano_c, seq = c.get("anoCompra"), c.get("sequencialCompra")
                        if isinstance(ano_c, int) and isinstance(seq, int) and ano_c and seq:
                            pagina_item = 1
                            while True:
                                url_itens = (
                                    f"{PNCP_API}/orgaos/{CNPJ_PREFEITURA}/compras/"
                                    f"{ano_c}/{seq}/itens?pagina={pagina_item}&tamanhoPagina=100"
                                )
                                try:
                                    itens = http_get_json(url_itens, pausa=1.0)
                                except urllib.error.HTTPError:
                                    itens = None
                                if not itens:
                                    break
                                lista = itens if isinstance(itens, list) else itens.get("data", [])
                                if not lista:
                                    break
                                for it in lista:
                                    novos_itens.append((
                                        controle, it.get("numeroItem"),
                                        it.get("descricao"), it.get("quantidade"),
                                        it.get("unidadeMedida"),
                                        it.get("valorUnitarioEstimado"),
                                        it.get("valorTotal"),
                                    ))
                                    contagens["licitacao_itens"] += 1
                                if len(lista) < 100:
                                    break
                                pagina_item += 1
                    if pagina >= (d.get("totalPaginas") or 1):
                        break
                    pagina += 1
        # Coleta completa: só agora substitui o conteúdo anterior.
        db.execute("DELETE FROM licitacoes")
        db.execute("DELETE FROM licitacao_itens")
        db.executemany("INSERT OR REPLACE INTO licitacoes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                       novas_licitacoes)
        db.executemany("INSERT OR REPLACE INTO licitacao_itens VALUES (?,?,?,?,?,?,?)",
                       novos_itens)
        db.commit()
        contagens.update(coletar_arquivos_pncp(
            db, [(l[0], l[3], l[4]) for l in novas_licitacoes]))
        registrar_coleta(db, "PNCP (Prefeitura de Lavrinhas)", "ok",
                        json.dumps(contagens), inicio)
    except LimiteAtingido as e:
        db.commit()
        registrar_coleta(db, "PNCP (Prefeitura de Lavrinhas)", "limite_429", str(e), inicio)
        raise
    return contagens


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--db", default=str(Path(__file__).parent / "dados" / "prometeu.db"))
    ap.add_argument("--sem-pncp", action="store_true")
    ap.add_argument("--sem-sapl", action="store_true")
    ap.add_argument("--so-arquivos-pncp", action="store_true",
                    help="só arquivos/vencedores documentais, a partir das licitações já no banco")
    args = ap.parse_args()
    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(args.db)
    db.executescript(SCHEMA)
    colunas = {r[1] for r in db.execute("PRAGMA table_info(normas)")}
    if "tipo" not in colunas:
        db.execute("ALTER TABLE normas ADD COLUMN tipo TEXT")
        db.commit()
    if args.so_arquivos_pncp:
        linhas = db.execute(
            "SELECT numero_controle_pncp, ano, sequencial FROM licitacoes").fetchall()
        print("Coletando arquivos PNCP...")
        print(" ", coletar_arquivos_pncp(db, linhas))
        db.close()
        print("Banco gravado em", args.db)
        return
    if not args.sem_sapl:
        print("Coletando SAPL...")
        print(" ", coletar_sapl(db))
    if not args.sem_pncp:
        print("Coletando PNCP...")
        print(" ", coletar_pncp(db))
    db.close()
    print("Banco gravado em", args.db)


if __name__ == "__main__":
    main()

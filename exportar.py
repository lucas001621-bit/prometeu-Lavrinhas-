#!/usr/bin/env python3
"""Exporta JSONs estáticos a partir do SQLite para o site consumir.

O site NUNCA chama SAPL/PNCP direto: lê só estes JSONs.
Uso: python3 exportar.py [--db dados/prometeu.db] [--saida site/dados]
"""
import argparse
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

# Ordem ideológica editorial dos partidos (esquerda -> direita).
# Escala de Bolognesi, Ribeiro & Codato (Dados, 2023), mesma do protótipo.
ESPECTRO = ["SOLIDARIEDADE", "PSD", "REPUBLICANOS", "PP", "UNIÃO", "UNIAO", "PL"]

# --- Recorte oficial dos números (DECISÃO PENDENTE DO LUCAS) ---
# Presença e última sessão divergem entre protótipo e esta versão porque
# usam endpoints/recortes diferentes do SAPL. Ver seção "Divergência de
# números" no README. Para trocar o recorte, mude aqui e rode de novo;
# o texto do recorte é exportado e exibido na tela.
RECORTE = {
    # presencaordemdia = presença registrada na ordem do dia da sessão.
    # Alternativa no SAPL: presencasessao (presença na sessão inteira),
    # que o protótipo aparentemente usou (84 sessões com lista, 8 presentes
    # na 18ª Ordinária). O coletor hoje só baixa presencaordemdia.
    "presenca_fonte": "sessao/presencaordemdia",
    "presenca_desde": "2025-01-01",
    "presenca_texto": ("Presença calculada sobre as sessões de 2025 em diante "
                       "com lista de presença da ordem do dia registrada no "
                       "SAPL (endpoint presencaordemdia). Recorte em revisão: "
                       "o protótipo usava outro recorte (84 sessões)."),
    "sessao_texto": ("Presentes e votadas conforme a ordem do dia registrada "
                     "no SAPL (presencaordemdia + registrovotacao). Recorte em "
                     "revisão: outra leitura do SAPL mostra 8 presentes e 3 "
                     "votadas nesta sessão."),
}


def https(url):
    """Sobe http:// do SAPL para https:// (evita mixed content)."""
    if isinstance(url, str) and url.startswith("http://sapl.lavrinhas.sp.leg.br"):
        return "https://" + url[len("http://"):]
    return url


# Votos de 2024 (TSE, soma por seção — ver dados/mapa-tse2024.json).
# Preenchem o que o SAPL não traz (Matheus da Costa e Prof. Cleber).
VOTOS_TSE2024 = {6: 311, 7: 194, 12: 251, 13: 161, 16: 189, 17: 111,
                 18: 164, 19: 185, 20: 213, 21: 95}
# Fotos oficiais de candidatura TSE 2024, arquivos locais em site/fotos/
# (extraídas do pacote foto_cand2024_SP_div.zip do CDN do TSE em 16/12/2026).
FOTOS_TSE2024 = {6: "fotos/6.jpeg", 7: "fotos/7.jpg", 12: "fotos/12.jpg",
                 13: "fotos/13.jpeg", 16: "fotos/16.jpg", 17: "fotos/17.jpeg",
                 18: "fotos/18.jpg", 19: "fotos/19.jpeg", 20: "fotos/20.jpeg",
                 21: "fotos/21.jpg"}

REGRAS_POPULAR = [
    # variantes com erro de digitação/aspas no início da ementa oficial
    (r"^[\s\"“”'‘’\.]+", ""),
    (r"^(solicitamos|solicito|solicita|olicito|sclicito|requeremos|requeiro|indicamos|indico|pedimos|peço|peco)"
     r"[\s,\.']*(é\s+)?(respeitosamente[\s,]+)?"
     r"(ao|à|a)\s+(respeitoso\s+|repeitavel\s+|respeitável\s+)?"
     r"(executivo municipal|poder executivo municipal|poder executivo|prefeitura)"
     r"(\s+(municipal|de lavrinhas))?[,.;:]?\s*(que\s+)?(estude a possibilidade de[,\s]*)?"
     r"(através do setor responsável[,\s]*)?(proceder com\s+|proceder\s+|realizar\s+)?",
     "pediu à Prefeitura: "),
    (r"^(solicitamos|solicito|solicita|olicito|sclicito|requeremos|requeiro|indicamos|indico|pedimos|peço|peco)"
     r"[\s,\.']*(é\s+)?respeitosamente[\s,]+", "pediu "),
    (r"^(solicitamos|solicito|solicita|olicito|sclicito|requeremos|requeiro|indicamos|indico|pedimos|peço|peco)\s+",
     "pediu "),
    (r"^solicita[cç][aã]o de informa[cç][oõ]es\s+", "pediu informações "),
    (r"^solicitacão informa[cç][oõ]es\s+", "pediu informações "),
    (r"^\s*(solicito|requeiro|indico|peço|peco)[,\s]+(respeitosamente[,\s]+)?"
     r"(ao|à|a)\s+(excelentíssimo\s+|excelentissimo\s+|ilustríssimo\s+)?"
     r"(senhor\s+|senhora\s+)?(prefeito|prefeita|presidente)(\s+(municipal|de lavrinhas))?[,.;:]?\s*",
     "pediu à Prefeitura: "),
    (r"^\s*(solicito|requeiro|indico|peço|peco)\s+(respeitosamente\s+)?"
     r"(providências|providencias)\s+(no sentido de|para|quanto a)?\s*",
     "pediu providências: "),
    (r"^\s*(solicito|requeiro|indico|peço|peco)[,\s]+(respeitosamente[,\s]+)?"
     r"(ao|à|a)\s+(executivo municipal|poder executivo|prefeitura)(\s+(municipal|de lavrinhas))?[,.;:]?\s*"
     r"(que\s+)?(estude a possibilidade de[,\s]*)?"
     r"(através do setor responsável[,\s]*)?(proceder com\s+)?",
     "pediu à Prefeitura: "),
    (r"^\s*dispõe sobre\s+", "trata de "),
    (r"^\s*dispoe sobre\s+", "trata de "),
    (r"^\s*altera\s+", "muda "),
    (r"^\s*institui\s+", "cria "),
    (r"^\s*autoriza\s+", "autoriza "),
    (r"^\s*denomina\s+", "dá nome a "),
    (r"\s+", " "),
]


def linguagem_popular(ementa, autor=None):
    """Tradução por regra, fiel à ementa. Não acrescenta fato novo."""
    texto = (ementa or "").strip()
    if not texto:
        return ""
    # ementa em CAIXA ALTA vira frase normal
    if texto == texto.upper():
        texto = texto.capitalize()
    for padrao, troca in REGRAS_POPULAR:
        texto = re.sub(padrao, troca, texto, flags=re.IGNORECASE)
    texto = texto.strip()
    if autor:
        texto = f"{autor} {texto[0].lower()}{texto[1:]}" if texto else autor
    return texto[:1].upper() + texto[1:] if texto else texto


def linhas(db, sql, params=()):
    db.row_factory = sqlite3.Row
    return [dict(r) for r in db.execute(sql, params)]


def main():
    base = Path(__file__).parent
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--db", default=str(base / "dados" / "prometeu.db"))
    ap.add_argument("--saida", default=str(base / "site" / "dados"))
    args = ap.parse_args()
    saida = Path(args.saida)
    saida.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(args.db)

    coletas = linhas(db, "SELECT fonte, terminada_em, status FROM coletas"
                         " ORDER BY id DESC LIMIT 4")
    ultima = max((c["terminada_em"] for c in coletas if c["terminada_em"]), default=None)

    # --- vereadores com presença % e produção ---
    # denominador: sessões de 2025+ que têm lista de presença registrada
    sessoes_com_lista = [r["sessao_id"] for r in linhas(
        db, "SELECT DISTINCT p.sessao_id FROM presencas p"
            " JOIN sessoes s ON s.id = p.sessao_id WHERE s.data_inicio >= ?",
            (RECORTE["presenca_desde"],))]
    total_sessoes = len(sessoes_com_lista)
    vereadores = linhas(db, "SELECT * FROM vereadores ORDER BY titular DESC, nome_parlamentar")
    for v in vereadores:
        presentes = db.execute(
            "SELECT COUNT(*) FROM presencas WHERE vereador_id=? AND sessao_id IN (%s)"
            % ",".join("?" * len(sessoes_com_lista) or "NULL"),
            [v["id"]] + sessoes_com_lista,
        ).fetchone()[0] if sessoes_com_lista else 0
        v["presenca"] = {
            "presentes": presentes, "total_sessoes": total_sessoes,
            "percentual": round(100 * presentes / total_sessoes, 1) if total_sessoes else None,
        }
        v["producao"] = linhas(
            db, "SELECT m.tipo_descricao AS tipo, m.ano, COUNT(*) AS total"
                " FROM autorias a JOIN materias m ON m.id = a.materia_id"
                " WHERE a.vereador_id=? GROUP BY m.tipo_descricao, m.ano"
                " ORDER BY m.ano, total DESC", (v["id"],))
        v["total_materias"] = sum(p["total"] for p in v["producao"])
        # O SAPL repete o e-mail da assessoria parlamentar nos 10 cadastros:
        # não é contato individual do vereador.
        v["email_tipo"] = "assessoria_parlamentar_camara" if v.get("email") else None
        v.pop("fotografia", None)  # minimização: frontend usa foto local TSE
        if v.get("votos_recebidos") is None and v["id"] in VOTOS_TSE2024:
            v["votos_recebidos"] = VOTOS_TSE2024[v["id"]]
            v["votos_fonte"] = "TSE, Eleições 2024 (soma por seção)"
        v["foto_tse2024"] = FOTOS_TSE2024.get(v["id"])
        sigla = (v.get("partido_sigla") or "").upper()
        v["espectro"] = ESPECTRO.index(sigla) if sigla in ESPECTRO else 99
    vereadores.sort(key=lambda v: (v["espectro"], v["nome_parlamentar"] or ""))

    # --- matérias com autores e linguagem popular ---
    materias = linhas(db, "SELECT * FROM materias ORDER BY data_apresentacao DESC, id DESC")
    autores_por_materia = {}
    for a in linhas(db, "SELECT * FROM autorias ORDER BY primeiro_autor DESC"):
        autores_por_materia.setdefault(a["materia_id"], []).append(a)
    for m in materias:
        autores = autores_por_materia.get(m["id"], [])
        m["autores"] = [a["autor_nome"] for a in autores]
        m["link_oficial"] = https(m.get("link_oficial"))
        m.pop("texto_original", None)  # não usado pelo frontend
        primeiro = autores[0]["autor_nome"].title() if autores else None
        m["titulo_popular"] = linguagem_popular(m["ementa"], primeiro)

    normas = linhas(db, "SELECT * FROM normas ORDER BY ano DESC, CAST(numero AS INTEGER) DESC")
    for n in normas:
        n["titulo_popular"] = linguagem_popular(n["ementa"])
        n["link_oficial"] = https(n.get("link_oficial"))
        n.pop("texto_integral", None)  # não usado pelo frontend

    # --- última sessão com registro completo (presença + votação) ---
    ultima_sessao = None
    candidatas = linhas(
        db, "SELECT * FROM sessoes WHERE data_inicio >= '2025-01-01'"
            " ORDER BY data_inicio DESC, id DESC LIMIT 30")
    for s in candidatas:
        presentes = linhas(
            db, "SELECT v.nome_parlamentar, v.partido_sigla FROM presencas p"
                " JOIN vereadores v ON v.id = p.vereador_id WHERE p.sessao_id=?"
                " ORDER BY v.nome_parlamentar", (s["id"],))
        votadas = linhas(
            db, "SELECT m.id, m.tipo_descricao, m.numero, m.ano, m.ementa, m.link_oficial,"
                " vt.votos_sim, vt.votos_nao, vt.abstencoes"
                " FROM votacoes vt JOIN materias m ON m.id = vt.materia_id"
                " WHERE vt.sessao_id=?", (s["id"],))
        if presentes or votadas:
            for vt in votadas:
                vt["titulo_popular"] = linguagem_popular(vt.pop("ementa"))
            for vt in votadas:
                vt["link_oficial"] = https(vt.get("link_oficial"))
            s["url_pauta"] = https(s.get("url_pauta"))
            s["url_ata"] = https(s.get("url_ata"))
            s["recorte"] = RECORTE["sessao_texto"]
            s["presentes"] = presentes
            s["votadas"] = votadas
            ultima_sessao = s
            break

    # --- licitações com itens ---
    licitacoes = linhas(db, "SELECT * FROM licitacoes ORDER BY valor_estimado DESC")
    itens = linhas(db, "SELECT * FROM licitacao_itens ORDER BY numero_item")
    itens_por_licitacao = {}
    for it in itens:
        itens_por_licitacao.setdefault(it["numero_controle_pncp"], []).append(it)
    tabelas = {r[0] for r in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    arquivos_por_licitacao, vencedores_por_licitacao = {}, {}
    if "licitacao_arquivos" in tabelas:
        for a in linhas(db, "SELECT * FROM licitacao_arquivos"
                            " ORDER BY sequencial_documento"):
            arquivos_por_licitacao.setdefault(
                a["numero_controle_pncp"], []).append(a)
    if "licitacao_vencedores" in tabelas:
        for v in linhas(db, "SELECT * FROM licitacao_vencedores ORDER BY lotes DESC"):
            vencedores_por_licitacao.setdefault(
                v["numero_controle_pncp"], []).append(v)
    for lic in licitacoes:
        lic["itens"] = itens_por_licitacao.get(lic["numero_controle_pncp"], [])
        lic["arquivos"] = arquivos_por_licitacao.get(lic["numero_controle_pncp"], [])
        lic["vencedores"] = vencedores_por_licitacao.get(
            lic["numero_controle_pncp"], [])
        lic["titulo_popular"] = linguagem_popular(lic["objeto"])
    com_vencedor = sum(1 for l in licitacoes if l["vencedores"])

    resumo = {
        "gerado_em": datetime.now(timezone.utc).isoformat(),
        "ultima_coleta": ultima,
        "coletas": coletas,
        "contadores": {
            "vereadores_titulares": sum(1 for v in vereadores if v["titular"]),
            "vereadores_total_ativos": len(vereadores),
            "materias_2025_2026": len(materias),
            "normas_2025_2026": len(normas),
            "licitacoes": len(licitacoes),
            "licitacoes_com_vencedor_documental": com_vencedor,
            "licitacoes_valor_estimado": round(
                sum(l["valor_estimado"] or 0 for l in licitacoes), 2),
            "sessoes_com_lista_presenca": total_sessoes,
        },
        "recorte_presenca": RECORTE["presenca_texto"],
        "limitacoes": [
            "Voto individual não existe no SAPL (0 registros): só resultado agregado.",
            f"Empresa vencedora: os campos estruturados do PNCP não trazem vencedor nem valor homologado; extraímos dos documentos oficiais anexados (adjudicação/ratificação/homologação) em {com_vencedor} de {len(licitacoes)} contratações, sempre com link para o documento. Nas demais, o documento anexado é edital, parecer ou relatório sem fornecedor — não afirmamos quem venceu.",
            "Valores de licitação são estimados, não o valor final pago. Valor de documento só é exibido quando a ratificação declara um valor único.",
            "Mapa de votação: limites de bairro aproximados (sem malha oficial do IBGE), agrupados por local de votação do TSE.",
            "Fotos e votos de 2024: TSE (fotos oficiais de candidatura).",
        ],
    }

    # Dados versionados (não vêm do coletor): mapa TSE 2024 e Lei Orgânica.
    for nome in ("mapa-tse2024.json", "lei-organica.json"):
        origem = base / "dados" / nome
        if origem.exists():
            destino = "mapa.json" if nome.startswith("mapa") else nome
            (saida / destino).write_text(origem.read_text(encoding="utf-8"),
                                         encoding="utf-8")
            print(destino, "ok (versionado)")
        else:
            print("AVISO: dados/%s ausente; aba correspondente fica indisponível" % nome)

    arquivos = {
        "resumo.json": resumo,
        "vereadores.json": vereadores,
        "materias.json": materias,
        "normas.json": normas,
        "licitacoes.json": licitacoes,
        "ultima-sessao.json": ultima_sessao,
    }
    for nome, conteudo in arquivos.items():
        (saida / nome).write_text(
            json.dumps(conteudo, ensure_ascii=False, indent=1), encoding="utf-8")
        print(nome, "ok")
    print(json.dumps(resumo["contadores"], ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()

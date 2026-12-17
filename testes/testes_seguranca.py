#!/usr/bin/env python3
"""Testes de segurança do PROMETEU Lavrinhas (só biblioteca padrão).

Rodar: python3 -m unittest testes/testes_seguranca.py
Falha se voltar: segredo no código, handler/style inline, link não-https,
cabeçalho faltando, banco commitado pelo CI, download fora da allowlist,
campo desnecessário nos JSONs ou contador divergente.
"""
import io
import json
import re
import sys
import unittest
import zipfile
from pathlib import Path

BASE = Path(__file__).parent.parent
sys.path.insert(0, str(BASE))


def ler(rel):
    return (BASE / rel).read_text(encoding="utf-8")


class TestSegredos(unittest.TestCase):
    PADROES = [
        r"ghp_[A-Za-z0-9]{20,}", r"github_pat_[A-Za-z0-9_]{20,}",
        r"sk-[A-Za-z0-9]{20,}", r"AKIA[0-9A-Z]{16}",
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
        r"(?i)(api[_-]?key|secret|password|passwd)\s*[:=]\s*['\"][^'\"]{8,}['\"]",
    ]

    def test_sem_segredos_no_codigo(self):
        for rel in ["coletor.py", "exportar.py", "site/app.js", "site/index.html",
                    "site/style.css", "vercel.json", "README.md",
                    ".github/workflows/coletar.yml"]:
            texto = ler(rel)
            for padrao in self.PADROES:
                self.assertIsNone(re.search(padrao, texto),
                                  f"possível segredo em {rel}: {padrao}")

    def test_sem_dependencias(self):
        for nome in ["package.json", "requirements.txt", "Pipfile", "pyproject.toml"]:
            self.assertFalse((BASE / nome).exists(), f"dependência nova: {nome}")


class TestFrontend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.js = ler("site/app.js")
        cls.html = ler("site/index.html")

    def test_sem_inline(self):
        for texto in (self.js, self.html):
            self.assertNotIn("onclick=", texto)
            self.assertNotRegex(texto, r'\sstyle="')
        self.assertNotIn("eval(", self.js)
        self.assertNotIn("document.write", self.js)
        self.assertNotIn("localStorage", self.js)
        self.assertNotIn("sessionStorage", self.js)

    def test_link_so_https_e_noreferrer(self):
        self.assertIn('url.protocol === "https:"', self.js)
        self.assertNotIn('url.protocol === "http:"', self.js)
        self.assertNotIn('rel="noopener">', self.js)
        self.assertIn("noopener noreferrer", self.js)

    def test_foto_local_validada(self):
        self.assertIn("fotoLocal", self.js)
        self.assertIn(r"/^fotos\/[A-Za-z0-9._-]+$/", self.js)

    def test_escape_presente(self):
        self.assertIn("const esc =", self.js)
        # nenhum href dinâmico sem encodeURIComponent/esc/linkSeguro
        for m in re.finditer(r'href="\$\{([^}]+)\}"', self.js):
            expr = m.group(1)
            self.assertTrue(
                any(k in expr for k in ("encodeURIComponent", "esc(", "linkSeguro")),
                f"href dinâmico sem proteção: {expr}")


class TestCabecalhos(unittest.TestCase):
    OBRIGATORIOS = ["Content-Security-Policy", "X-Content-Type-Options",
                    "Referrer-Policy", "X-Frame-Options", "Permissions-Policy",
                    "Strict-Transport-Security", "Cross-Origin-Opener-Policy",
                    "Cross-Origin-Resource-Policy"]

    def test_vercel_json(self):
        for rel in ["vercel.json", "deploy/vercel.json"]:
            d = json.loads(ler(rel))
            hs = {h["key"]: h["value"] for h in d["headers"][0]["headers"]}
            for k in self.OBRIGATORIOS:
                self.assertIn(k, hs, f"{rel} sem {k}")
            csp = hs["Content-Security-Policy"]
            for trecho in ["default-src 'self'", "script-src 'self'",
                           "object-src 'none'", "form-action 'none'",
                           "frame-ancestors 'none'", "base-uri 'self'"]:
                self.assertIn(trecho, csp)
            self.assertNotIn("'unsafe-inline'", csp)
            self.assertNotIn("'unsafe-eval'", csp)

    def test_headers_arquivo(self):
        for rel in ["site/_headers", "deploy/_headers"]:
            texto = ler(rel)
            for k in self.OBRIGATORIOS:
                self.assertIn(k, texto, f"{rel} sem {k}")


class TestColetor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import coletor
        cls.c = coletor

    def test_allowlist_documento(self):
        c = self.c
        self.assertTrue(c.url_documento_permitida("https://pncp.gov.br/api/x.pdf"))
        for ruim in ["http://pncp.gov.br/x", "https://evil.com/x",
                     "https://pncp.gov.br.evil.com/x", "file:///etc/passwd",
                     "javascript:alert(1)", "", None]:
            self.assertFalse(c.url_documento_permitida(ruim), ruim)

    def test_zip_bomb_docx(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("word/document.xml", "A" * (11 * 1024 * 1024))
        self.assertEqual(self.c.texto_documento(buf.getvalue()), "")

    def test_sql_parametrizado(self):
        for rel in ["coletor.py", "exportar.py"]:
            texto = ler(rel)
            self.assertNotRegex(texto, r'execute\(\s*f"')
            self.assertNotRegex(texto, r"execute\([^)]*%\s*\(")
            self.assertNotIn("shell=True", texto)
            self.assertNotIn("os.system", texto)


class TestCIeDados(unittest.TestCase):
    def test_workflow_minimo(self):
        for rel in [".github/workflows/coletar.yml",
                    "deploy/.github/workflows/coletar.yml"]:
            texto = ler(rel)
            self.assertIn("permissions:", texto)
            self.assertNotIn("write-all", texto)
            self.assertNotIn("prometeu.db", texto.split("git add")[1].split("\n")[0])
            self.assertIn("timeout-minutes", texto)

    def test_gitignore_banco_e_env(self):
        gi = ler(".gitignore")
        self.assertIn("*.db", gi)
        self.assertIn(".env", gi)

    def test_jsons_minimizados_e_contadores(self):
        v = json.loads(ler("site/dados/vereadores.json"))
        self.assertNotIn("fotografia", v[0])
        m = json.loads(ler("site/dados/materias.json"))
        self.assertNotIn("texto_original", m[0])
        n = json.loads(ler("site/dados/normas.json"))
        self.assertNotIn("texto_integral", n[0])
        r = json.loads(ler("site/dados/resumo.json"))["contadores"]
        self.assertEqual(r["vereadores_titulares"], 9)
        self.assertEqual(r["materias_2025_2026"], 1116)
        self.assertEqual(r["normas_2025_2026"], 158)
        self.assertEqual(r["licitacoes"], 65)
        self.assertEqual(r["licitacoes_valor_estimado"], 25587879.57)
        # nenhum CPF nos JSONs publicados
        for nome in ["vereadores", "materias", "normas", "licitacoes", "mapa"]:
            self.assertIsNone(
                re.search(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b",
                          ler(f"site/dados/{nome}.json")), nome)


if __name__ == "__main__":
    unittest.main(verbosity=2)

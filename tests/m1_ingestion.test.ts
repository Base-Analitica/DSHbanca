import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, validateConfig } from "../src/lib/config"
import { loadCanonicalLatexManuscript } from "../src/lib/latex_loader"
import { planExhaustiveAnalysisBatches } from "../src/lib/analysis_coverage"
import { computePlanIdentity } from "../src/lib/analysis_checkpoint"
import { bancaValidate } from "../src/tools/banca_validate"
import { bancaContext } from "../src/tools/banca_context"
import { bancaAuditar } from "../src/tools/banca_auditar"
import { bancaSintese } from "../src/tools/banca_sintese"

const VALID_TEX = String.raw`\documentclass{article}
\begin{document}
\section{Introdução}
Texto acadêmico Unicode: ação, análise, 東京, 🧪.
\end{document}
`
const MAIN = ".banca/project.json"
const EXPECTED_FINGERPRINT = "2dd7e713f99124c518fe4a60f419d999faa17692079d3ac4d1e6fe0c829ff964"
const EXPECTED_PLAN_ID = "63fff8c3dcb161a02af7369f6c8d6f6375886a3044ffa6a22f614517395a63f4"

function tree(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, name)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, contents)
  }
}
function config(format = "latex", main = "main.tex", chapters = ["chapters/*.tex"]): object {
  return {
    version: 1,
    manuscript: { format, root: ".", main, bib: "refs.bib", chapters, outputDir: "out" },
    compile: { enabled: false, command: [] }, allowedPaths: ["**/*.tex", "**/*.bib", "**/*.md"],
    protectedPaths: [".git/**", ".banca/**"], immutableFacts: [], externalDependencies: [],
    rubricProfile: "banca-rigorosa", targetScore: 9, mcp: { crossrefAcademicEnabled: false },
  }
}
function writeConfig(root: string, value: unknown): void {
  mkdirSync(join(root, ".banca"), { recursive: true })
  writeFileSync(join(root, MAIN), typeof value === "string" ? value : JSON.stringify(value))
}
function errorCode(output: unknown): string | undefined {
  return String(output).match(/^code=([^\r\n]+)$/m)?.[1]
}
function hashes(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name)
      const relative = absolute.slice(root.length + 1).split("\\").join("/")
      if (entry.isDirectory()) walk(absolute)
      else if (entry.isFile()) result[relative] = createHash("sha256").update(readFileSync(absolute)).digest("hex")
    }
  }
  walk(root)
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)))
}

describe("M1 manuscript ingestion contract (#192)", () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "m1-ingestion-")) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test("pins exact manuscript fingerprint and simple plan identity", () => {
    tree(root, { "main.tex": VALID_TEX })
    writeConfig(root, config("latex", "main.tex", []))
    const loaded = loadCanonicalLatexManuscript(root, loadConfig(root))
    expect(loaded.complete).toBe(true)
    expect(loaded.fingerprint).toBe(EXPECTED_FINGERPRINT)
    const plan = planExhaustiveAnalysisBatches(loaded, 50000)
    expect(plan.status).toBe("complete")
    expect(plan.fingerprint).toBe(EXPECTED_FINGERPRINT)
    expect(computePlanIdentity(plan)).toBe(EXPECTED_PLAN_ID)
  })

  test("expands includes, discovers supplements, handles BOM/CRLF and changes identity", () => {
    tree(root, {
      "main.tex": "\uFEFF\\section{Resumo}\r\nTexto inicial.\r\n\\input{chapters/intro}\r\nConclusão.\r\n",
      "chapters/intro.tex": "\\section{Introdução}\r\nTexto Unicode: ação, 東京, 🧪.\r\n",
      "chapters/extra.tex": "Complemento com conteúdo acadêmico.\r\n",
    })
    writeConfig(root, config())
    const loaded = loadCanonicalLatexManuscript(root, loadConfig(root))
    expect(loaded.complete).toBe(true)
    expect(loaded.orderedSources.map((source) => source.file)).toContain("chapters/intro.tex")
    expect(loaded.orderedSources.map((source) => source.file)).toContain("chapters/extra.tex")
    expect(loaded.orderedSources.map((source) => source.text).join(" ")).toContain("ação, 東京, 🧪")
    expect(loaded.fingerprint).toBe("35af81746c255f56d731ef562d8b0aafd0c4ff503ca7d4a578366d51b6b5deb0")
    expect(computePlanIdentity(planExhaustiveAnalysisBatches(loaded, 50000))).toBe(
      "6058ac0e11249563f2ee11b35b9af2bcb2283e29980a162a77eda38d07d29119",
    )
    const oldFingerprint = loaded.fingerprint
    writeFileSync(join(root, "chapters/intro.tex"), "\\section{Introdução}\r\nTexto alterado.\r\n")
    expect(loadCanonicalLatexManuscript(root, loadConfig(root)).fingerprint).not.toBe(oldFingerprint)
  })

  // Synthetic one-paragraph OOXML (Content Types, relationships and word/document.xml).
  const docx = Buffer.from([
    "UEsDBBQAAAAIANVxkF10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPAC",
    "Vuq2EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVord",
    "La/ZBF+rRJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/",
    "tcUUNDEb3ztbfhWHxn/ugOfbmgdQSwMEFAAAAAgA1XGQXWF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQ",
    "DrCzWlgYoLLZ1ngBAsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+",
    "ng9AW4MrsTXZYiWnxe44uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsDBBQAAAAIANVxkF3TmveG",
    "cQAAAJQAAAARAAAAd29yZC9kb2N1bWVudC54bWxFzjEOwjAMBdCroB4AFwaGKOQGHCIkoa1U25FjlHJ76jKwvC/r/8G+u8zp",
    "jYX0tOFKzfX7MKtWB9DSXDC2M9dCe/diwaj7KRN0llyFU2ltoQlXuI7jDTAuNATf3ZPzx7IaYmh4XDxYmnJYD39b+P8RvlBL",
    "AQIUAxQAAAAIANVxkF10JJxTuwAAAD4BAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAA",
    "AAgA1XGQXWF7L0OJAAAA8gAAAAsAAAAAAAAAAAAAAIAB7AAAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgA1XGQXdOa94ZxAAAA",
    "lAAAABEAAAAAAAAAAAAAAIABngEAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAADAAMAuQAAAD4CAAAAAA==",
  ].join(""), "base64")
  const pdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources <<>> >>
endobj
xref
0 4
0000000000 65535 f\r
0000000009 00000 n\r
0000000058 00000 n\r
0000000115 00000 n\r
trailer
<< /Size 4 /Root 1 0 R >>
startxref
202
%%EOF
`
  test.each(["%PDF-1.4\n\\documentclass{article}\n", "%PDF-1.7\nFragmento válido.", "%PDF-exemplo\nTexto."])("does not reject LaTeX comments: %s", (text) => {
    tree(root, { "main.tex": text })
    expect(loadCanonicalLatexManuscript(root, loadConfig(root)).complete).toBe(true)
  })

  const maintainerVerbatimExample = String.raw`\documentclass{article}
\begin{document}
\begin{verbatim}
%PDF-1.7
1 0 obj
\end{verbatim}
\end{document}`
  test.each([
    ["verbatim example", maintainerVerbatimExample, ""],
    ["text before PDF-like signature", "Texto anterior preservado.\n%PDF-1.7\n1 0 obj\nContinuação preservada.", ""],
    ["modular document with verbatim example",
      "\\documentclass{article}\n\\begin{document}\n\\input{chapters/pdf-example}\n\\end{document}",
      "\\begin{verbatim}\n%PDF-1.7\n1 0 obj\n\\end{verbatim}"],
  ])("preserves LaTeX text and canonical identities for %s", (_label, mainText, chapter) => {
    tree(root, { "main.tex": mainText })
    if (chapter) tree(root, { "chapters/pdf-example.tex": chapter })
    writeConfig(root, config("latex", "main.tex", []))
    const loaded = loadCanonicalLatexManuscript(root, loadConfig(root))
    expect(loaded.complete).toBe(true)
    const sourceFile = chapter ? "chapters/pdf-example.tex" : "main.tex"
    expect(loaded.orderedSources.find((source) => source.file === sourceFile)?.text).toBe(chapter || mainText)
    expect(loaded.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    const plan = planExhaustiveAnalysisBatches(loaded, 50000)
    expect(plan.status).toBe("complete")
    expect(plan.fingerprint).toBe(loaded.fingerprint)
    expect(computePlanIdentity(plan)).toMatch(/^[a-f0-9]{64}$/)
  })

  const rejected = [
    ["declared Markdown", "markdown", "main.md", "# Texto", "unsupported_format"],
    ["declared DOCX", "docx", "main.docx", "not parsed", "unsupported_format"],
    ["PDF declaration", "pdf", "main.pdf", "%PDF-1.7\n", "incompatible_format"],
    ["unknown declaration", "unknown-format", "main.tex", VALID_TEX, "incompatible_format"],
    ["truncated PDF with object", "latex", "main.tex", "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>", "incompatible_format"],
    ["PDF 2.0 with object", "latex", "main.tex", "%PDF-2.0\n1 0 obj\n<< /Type /Catalog >>", "incompatible_format"],
    ["BOM and leading spaces before PDF 1.7", "latex", "main.tex", "\uFEFF   %PDF-1.7\n1 0 obj\n<< /Type /Catalog >>", "incompatible_format"],
    ["PDF with binary comment", "latex", "main.tex", Buffer.concat([Buffer.from("%PDF-1.5\n%"), Buffer.from([0xff, 0]), Buffer.from("\n1 0 obj\n")]), "incompatible_format"],
    ["misleading extension with PDF", "latex", "main.tex", pdf, "incompatible_format"],
    ["misleading extension with ZIP", "latex", "main.tex", docx, "binary_content"],
    ["NUL binary", "latex", "main.tex", Uint8Array.from([0x61, 0, 0x62]), "binary_content"],
    ["invalid UTF-8", "latex", "main.tex", Uint8Array.from([0x61, 0xff]), "invalid_encoding"],
  ] as const

  test.each(rejected)("rejects %s with complete=false, diagnostic code and null fingerprint", (_label, format, main, content, expected) => {
    tree(root, { [main]: content })
    writeConfig(root, config(format, main, []))
    const loaded = loadCanonicalLatexManuscript(root, loadConfig(root))
    expect(loaded.complete).toBe(false)
    expect(loaded.diagnostics.map((diagnostic) => diagnostic.code)).toContain(expected)
    expect(loaded.fingerprint).toBeNull()
  })

  test.each(rejected)("all consumers preserve prior checkpoint state on %s", async (_label, format, main, content, expected) => {
    tree(root, { "main.tex": VALID_TEX })
    writeConfig(root, config("latex", "main.tex", []))
    const args = { projectRoot: root }
    const ctx = { directory: root }
    await bancaContext.execute(args, ctx)
    expect(Object.keys(hashes(root)).some((path) => path.includes("checkpoints") && path.endsWith(".json"))).toBe(true)
    tree(root, { [main]: content })
    writeConfig(root, config(format, main, []))
    const before = hashes(root)
    const validation = await bancaValidate.execute(args, ctx)
    const context = await bancaContext.execute(args, ctx)
    const audit = await bancaAuditar.execute({ ...args, manuscriptFingerprint: "0".repeat(64), batchId: "batch-0", findings: [] }, ctx)
    const synthesis = await bancaSintese.execute(args, ctx)
    expect(String(validation)).toContain(["pdf", "unknown-format"].includes(format) ? "config invalid" : "config valid")
    expect(String(validation)).toContain(expected)
    expect(String(context)).toContain(expected)
    expect(errorCode(audit)).toBe("blocked_plan")
    expect(String(audit)).toContain(expected)
    expect(String(synthesis)).toContain(expected)
    expect(hashes(root)).toEqual(before)
  })

  test.each(["input", "include", "supplement"])("blocks invalid UTF-8 in %s without a checkpoint", async (kind) => {
    tree(root, {
      "main.tex": kind === "supplement" ? "fragment" : `\\${kind}{chapters/invalid}\n`,
      "chapters/invalid.tex": Buffer.from([0xc0, 0xaf]),
    })
    writeConfig(root, config("latex", "main.tex", kind === "supplement" ? ["chapters/*.tex"] : []))
    const before = hashes(root)
    const loaded = loadCanonicalLatexManuscript(root, loadConfig(root))
    expect(loaded.fingerprint).toBeNull()
    expect(planExhaustiveAnalysisBatches(loaded, 50000).status).toBe("blocked")
    expect(await bancaContext.execute({ projectRoot: root }, { directory: root })).toContain("invalid_encoding")
    expect(hashes(root)).toEqual(before)
  })

  test("valid configuration distinguishes ready from incomplete without creating state", async () => {
    writeConfig(root, { version: 1 })
    const validate = () => bancaValidate.execute({ projectRoot: root }, { directory: root })
    expect(validateConfig(root).valid).toBe(true)
    expect(await validate()).toContain("incomplete_manuscript")
    tree(root, { "main.tex": "Fragmento UTF-8: � 𝜋\f" })
    const before = hashes(root)
    expect(await validate()).toContain("ready")
    expect(hashes(root)).toEqual(before)
  })

  test("invalid config is rejected by validation and all three consumers without writes", async () => {
    tree(root, { "main.tex": VALID_TEX })
    writeConfig(root, config("latex", "main.tex", []))
    const args = { projectRoot: root }
    const ctx = { directory: root }
    await bancaContext.execute(args, ctx)
    writeConfig(root, "{ invalid JSON }")
    const before = hashes(root)
    const validation = await bancaValidate.execute(args, ctx)
    const context = await bancaContext.execute(args, ctx)
    const audit = await bancaAuditar.execute({ ...args, manuscriptFingerprint: "0".repeat(64), batchId: "batch-0", findings: [] }, ctx)
    const synthesis = await bancaSintese.execute(args, ctx)
    expect(String(validation)).toContain("config invalid")
    for (const refusal of [context, audit, synthesis]) expect(errorCode(refusal)).toBe("invalid_config")
    expect(hashes(root)).toEqual(before)
  })
})

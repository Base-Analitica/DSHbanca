import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as toolsModule from "../src/lib/tools"
import { loadConfig } from "../src/lib/config"
import { loadCanonicalLatexManuscript } from "../src/lib/latex_loader"
import { planExhaustiveAnalysisBatches } from "../src/lib/analysis_coverage"
import { computePlanIdentity } from "../src/lib/analysis_checkpoint"
import { computeFindingIdentity, createAnalysisFinding } from "../src/lib/analysis_findings"
import {
  ANALYSIS_FINDINGS_STORE_VERSION,
  saveAnalysisFindings,
  type AnalysisFindingsStoreV1,
} from "../src/lib/state"

const TEX = "\\documentclass{article}\n\\begin{document}\nAntes 🧪 ação 東京\nTRECHO âncora citada\nDepois um\nDepois dois\nDepois três\n\\end{document}\n"

describe("banca_evidencia: evidência verificável do finding (#194)", () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "finding-evidence-"))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function setup(source = TEX, budget = 50000, fragment = "", lastLine?: number, category = "argument") {
    mkdirSync(join(root, ".banca"), { recursive: true })
    writeFileSync(join(root, ".banca", "project.json"), JSON.stringify({
      version: 1,
      manuscript: { format: "latex", root: ".", main: "main.tex", bib: "refs.bib", chapters: [], outputDir: "out" },
      analysis: { coverageMode: "exhaustive", maxCharactersPerBatch: budget },
    }))
    writeFileSync(join(root, "main.tex"), source)
    if (fragment) writeFileSync(join(root, "fragment.tex"), fragment)
    const manuscript = loadCanonicalLatexManuscript(root, loadConfig(root))
    const plan = planExhaustiveAnalysisBatches(manuscript, budget)
    const planId = computePlanIdentity(plan)
    const targetLine = (fragment || source).replace(/\r\n/g, "\n").split("\n").findIndex((line) => line.includes("TRECHO")) + 1
    const batch = plan.batches[0]
    const finding = createAnalysisFinding(plan, {
      category, severity: "warning", claim: "Verificar a afirmação da linha",
      evidence: "A fonte citada contém a afirmação", file: fragment ? "fragment.tex" : "main.tex", startLine: targetLine,
      endLine: lastLine ?? targetLine, sectionId: "sec:intro", manuscriptFingerprint: manuscript.fingerprint!, batchId: batch.batchId,
    })
    const store: AnalysisFindingsStoreV1 = {
      version: ANALYSIS_FINDINGS_STORE_VERSION, planId,
      manuscriptFingerprint: manuscript.fingerprint!, findings: [finding],
    }
    saveAnalysisFindings(root, store)
    return { plan, planId, batch, finding, store }
  }

  async function execute(root: string, planId: string, findingId: string): Promise<Record<string, any>> {
    const tools = await toolsModule.loadBancaTools()
    expect(tools.banca_evidencia).toBeDefined()
    const raw = await tools.banca_evidencia.execute({ planId, findingId }, { directory: root })
    return JSON.parse(String(raw))
  }

  function expectFailure(result: Record<string, any>, status: string) {
    expect(result.status).toBe(status)
    expect(result).not.toHaveProperty("excerpt")
    expect(result).not.toHaveProperty("source")
    expect(result).not.toHaveProperty("text")
  }

  test("returns exact line-range receipt and UTF-16 offsets for Unicode, retaining final LF", async () => {
    const { planId, batch, finding } = setup()
    const before = createHash("sha256").update(readFileSync(join(root, "main.tex"))).digest("hex")
    const result = await execute(root, planId, finding.findingId)
    expect(structuredClone(result)).toMatchObject({
      status: "source_verified", precision: "line_range", findingId: finding.findingId,
      planId, batchId: batch.batchId, manuscriptFingerprint: finding.manuscriptFingerprint,
      source: { file: "main.tex", startLine: finding.startLine, endLine: finding.endLine,
        sourceSpanIndex: expect.any(Number), startOffset: expect.any(Number), endOffset: expect.any(Number), offsetUnit: "utf16" },
      excerpt: "TRECHO âncora citada\n", excerptSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      context: { before: expect.any(String), after: expect.any(String), truncated: expect.any(Boolean) },
      interpretation: { claim: finding.claim, declaredEvidence: finding.evidence },
      recommendation: null, argumentativeRelation: null,
    })
    expect(result.source.startOffset).toBe(TEX.indexOf("TRECHO"))
    expect(result.source.endOffset).toBe(TEX.indexOf("TRECHO") + "TRECHO âncora citada\n".length)
    expect(result.excerptSha256).toBe(createHash("sha256").update("TRECHO âncora citada\n", "utf8").digest("hex"))
    expect(createHash("sha256").update(readFileSync(join(root, "main.tex"))).digest("hex")).toBe(before)
  })

  test("handles UTF-8 BOM and CRLF using source-faithful byte content and line offsets", async () => {
    const source = "\uFEFF\\documentclass{article}\r\n\\begin{document}\r\nAntes\r\nTRECHO âncora citada\r\nDepois\r\n\\end{document}\r\n"
    const { planId, finding } = setup(source)
    const result = await execute(root, planId, finding.findingId)
    expect(result.status).toBe("source_verified")
    expect(result.excerpt).toBe("TRECHO âncora citada\r\n")
    expect(result.source.startOffset).toBe(source.indexOf("TRECHO"))
  })

  test("limits context to two complete lines per side within the analyzed batch", async () => {
    const { planId, finding } = setup()
    const result = await execute(root, planId, finding.findingId)
    expect(result.status).toBe("source_verified")
    expect(result.context.before.split("\n").filter(Boolean).length).toBeLessThanOrEqual(2)
    expect(result.context.after.split("\n").filter(Boolean).length).toBeLessThanOrEqual(2)
  })

  test.each([
    ["TRECHO parcial", 6, "", "unresolved_legacy"],
    ["\\input{fragment}\n\\input{fragment}\n", 50000, "TRECHO repetido\n", "ambiguous_anchor"],
  ] as const)("fails closed for %s", async (main, budget, fragment, status) => {
    const { planId, finding } = setup(main, budget, fragment)
    expectFailure(await execute(root, planId, finding.findingId), status)
  })

  test("does not use lines beyond batch for context", async () => {
    const { planId, finding } = setup("TRECHO\nSECRET", 7)
    const result = await execute(root, planId, finding.findingId)
    expect(result.context).toEqual({ before: "", after: "", truncated: true })
  })

  test("preserves literal multiline include, ignores declared evidence", async () => {
    const fragment = "\uFEFFTRECHO e\u0301 🧪\r\nNão há efeito.  "
    const { planId, finding } = setup("\\input{fragment}", 50000, fragment, 2)
    const result = await execute(root, planId, finding.findingId)
    expect(result.excerpt).toBe(fragment)
    expect(result.interpretation.declaredEvidence).toBe(finding.evidence)
  })
  test.each(["TRECHO antes\\input{child}", "\\input{child}TRECHO depois"]) ("rejects partial source lines at includes: %s", async (main) => {
    writeFileSync(join(root, "child.tex"), "Outra fonte")
    const { planId, finding } = setup(main)
    expectFailure(await execute(root, planId, finding.findingId), "unresolved_legacy")
  })

  test("does not expose a partial context line or split a supplementary character", async () => {
    const { planId, finding } = setup("TRECHO\n🧪ABC\n", 12)
    const result = await execute(root, planId, finding.findingId)
    expect(result.context).toEqual({ before: "", after: "", truncated: true })
  })

  test("fails closed for stale plan/budget, changed manuscript, and removed source", async () => {
    const stale = setup()
    writeFileSync(join(root, ".banca", "project.json"), JSON.stringify({
      version: 1, manuscript: { format: "latex", root: ".", main: "main.tex", bib: "refs.bib", chapters: [], outputDir: "out" },
      compile: { enabled: false, command: [] }, allowedPaths: ["**/*.tex"], protectedPaths: [".git/**"],
      immutableFacts: [], externalDependencies: [], rubricProfile: "banca-rigorosa", targetScore: 9,
      mcp: { crossrefAcademicEnabled: false }, analysis: { coverageMode: "exhaustive", maxCharactersPerBatch: 10 },
    }))
    expectFailure(await execute(root, stale.planId, stale.finding.findingId), "stale_plan")

    const drift = setup()
    writeFileSync(join(root, "main.tex"), TEX.replace("TRECHO", "ALTERADO"))
    expectFailure(await execute(root, drift.planId, drift.finding.findingId), "stale_manuscript")
    const removed = setup()
    rmSync(join(root, "main.tex"))
    expectFailure(await execute(root, removed.planId, removed.finding.findingId), "source_unavailable")
  })

  test("absence is not a literal quotation", async () => {
    const { planId, finding } = setup(TEX, 50000, "", undefined, "absence")
    expectFailure(await execute(root, planId, finding.findingId), "not_applicable")
  })

  test("bounds context before a very long supplementary line", async () => {
    const { planId, finding } = setup("🧪".repeat(256) + "\nTRECHO\nOK")
    const result = await execute(root, planId, finding.findingId)
    expect(result.context).toEqual({ before: "", after: "OK", truncated: true })
  })

  test("rejects paths and valid IDs from different plans", async () => {
    const first = setup()
    const second = setup("TRECHO diferente")
    for (const id of ["../outside", second.finding.findingId]) {
      expectFailure(await execute(root, first.planId, id), "invalid_provenance")
    }
    expectFailure(await execute(root, "../outside", first.finding.findingId), "invalid_provenance")
  })
  test("rejects a hash-consistent finding outside the live batch", async () => {
    const { planId, finding, store } = setup()
    const outside = { ...finding, endLine: 999 }
    outside.findingId = computeFindingIdentity(outside)
    saveAnalysisFindings(root, { ...store, findings: [outside] })
    expectFailure(await execute(root, planId, outside.findingId), "invalid_anchor")
  })

  test("rejects a corrupted v1 store without echoing its content", async () => {
    const { planId, finding, store } = setup()
    const path = join(root, ".banca", "analysis", "findings", `${planId}.json`)
    store.findings[0].claim = "DO NOT ECHO"
    writeFileSync(path, JSON.stringify(store))
    expect(await execute(root, planId, finding.findingId)).toEqual({ status: "invalid_provenance" })
  })

  test("nested inclusion changes invalidate the receipt until exact restoration", async () => {
    const chapter = join(root, "chapter.tex")
    writeFileSync(chapter, "\\include{fragment}")
    const main = "Antes\n\\input{chapter}\nDepois"
    const { planId, finding } = setup(main, 50000, "TRECHO único")
    const original = await execute(root, planId, finding.findingId)
    expect(original.excerpt).toBe("TRECHO único")
    writeFileSync(join(root, "main.tex"), "Outra seção\n" + main)
    expectFailure(await execute(root, planId, finding.findingId), "stale_manuscript")
    writeFileSync(join(root, "main.tex"), main)
    expect(await execute(root, planId, finding.findingId)).toEqual(original)
  })

  test("is deterministic and read-only, preserving manuscript and persisted-store hashes", async () => {
    const { planId, finding } = setup()
    const tools = await toolsModule.loadBancaTools()
    const ctx = { directory: root }
    await tools.banca_context.execute({}, ctx)
    const { category, severity, claim, evidence, file, startLine, endLine, sectionId, manuscriptFingerprint, batchId } = finding
    const receipt = await tools.banca_auditar.execute({ manuscriptFingerprint, batchId,
      findings: [{ category, severity, claim, evidence, file, startLine, endLine, sectionId }] }, ctx)
    expect(JSON.parse(String(receipt)).findings[0]).toEqual(finding)
    const inventory = () => readdirSync(root, { recursive: true, encoding: "utf8" }).sort().map(name => {
      const path = join(root, name)
      return [name, statSync(path).isDirectory() ? null : createHash("sha256").update(readFileSync(path)).digest("hex")]
    })
    const before = inventory()
    const first = await execute(root, planId, finding.findingId)
    const second = await execute(root, planId, finding.findingId)
    expect(second).toEqual(first)
    expect(first.status).toBe("source_verified")
    expect(inventory()).toEqual(before)
  })
})

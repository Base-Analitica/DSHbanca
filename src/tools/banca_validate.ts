import { z } from "zod"
import { defineBancaTool } from "../lib/tool"
import { loadConfig, validateConfig } from "../lib/config"
import { ingestionDiagnostic, FORMAT_ERROR, INGESTION_MESSAGES } from "../lib/ingestion"
import { loadCanonicalLatexManuscript } from "../lib/latex_loader"
export const bancaValidate = defineBancaTool({
  description: "Validate .banca/project.json against schema.",
  args: {
    projectRoot: z.string().optional().describe("Project root (default: cwd)"),
  },
  execute: async (args, ctx) => {
    const root = args.projectRoot || ctx.directory
    const result = validateConfig(root)
    if (!result.valid) {
      const code = result.errors.length === 1 && result.errors[0] === FORMAT_ERROR ? "incompatible_format" : "invalid_config"
      return `✗ config invalid:\n${result.errors.map((error) => `  - ${error}`).join("\n")}\ningestion=${code}: ${INGESTION_MESSAGES[code]}`
    }

    const config = loadConfig(root)
    const manuscript = loadCanonicalLatexManuscript(root, config)
    const ingestion = ingestionDiagnostic(manuscript)
    return `✓ config valid\ningestion=${ingestion.code}: ${ingestion.message}`
  },
})

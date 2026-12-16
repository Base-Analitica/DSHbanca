import type { ProjectConfig } from "./config"
import type { CanonicalLatexManuscriptResult } from "./latex_loader"

export const FORMAT_ERROR = "manuscript.format must be latex|markdown|docx"
type ConfigRefusal = "invalid_config" | "incompatible_format"

// Preserve the refusal on the in-memory config without changing the persisted schema.
const CONFIG_INGESTION_STATUS: unique symbol = Symbol("config-ingestion-status")
type ConfigWithIngestionStatus = Required<ProjectConfig> & { [CONFIG_INGESTION_STATUS]?: ConfigRefusal }

export function markConfigStatus(config: Required<ProjectConfig>, code?: ConfigRefusal): Required<ProjectConfig> {
  if (code) Object.defineProperty(config, CONFIG_INGESTION_STATUS, { value: code, enumerable: false })
  return config
}

/** Returns sanitized ingestion state recorded before legacy config normalization. */
export function configIngestionStatus(config: ProjectConfig): ConfigRefusal | undefined {
  return (config as ConfigWithIngestionStatus)[CONFIG_INGESTION_STATUS]
}

export const INGESTION_MESSAGES = {
  invalid_config: "Configuração inválida; revise o JSON, a versão e o formato do manuscrito.",
  unsupported_format: "Markdown e DOCX ainda não têm ingestão; forneça os arquivos-fonte LaTeX.",
  incompatible_format: "Formato incompatível com a ingestão LaTeX; informe um manuscrito LaTeX válido.",
  binary_content: "Conteúdo binário detectado; forneça arquivos de texto UTF-8 em LaTeX.",
  invalid_encoding: "Codificação inválida; salve os arquivos do manuscrito como UTF-8 válido.",
  incomplete_manuscript: "Manuscrito incompleto; corrija os diagnósticos de leitura e inclusão antes da análise.",
  ready: "Fontes LaTeX prontas para o planejamento acadêmico.",
}

/** Fixed, actionable and sanitized summary for downstream academic consumers. */
export function ingestionDiagnostic(manuscript: CanonicalLatexManuscriptResult): { code: string; message: string } {
  const precedence = ["invalid_config", "unsupported_format", "incompatible_format", "binary_content", "invalid_encoding"] as const
  const found = precedence.find((code) => manuscript.diagnostics.some((diagnostic) => diagnostic.code === code))
  const code = found ?? (manuscript.complete && manuscript.fingerprint ? "ready" : "incomplete_manuscript")
  return { code, message: INGESTION_MESSAGES[code] }
}

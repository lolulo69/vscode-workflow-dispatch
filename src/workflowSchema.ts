import { parse as parseYaml } from 'yaml'

export type InputType = 'string' | 'boolean' | 'number' | 'choice' | 'environment'

export interface WorkflowInputSchema {
  name: string
  type: InputType
  description?: string
  required: boolean
  default?: string
  options?: string[]
}

interface RawInput {
  description?: string
  required?: boolean
  default?: string | number | boolean
  type?: string
  options?: string[]
}

interface RawWorkflow {
  on?: unknown
}

const VALID_TYPES = new Set<InputType>(['string', 'boolean', 'number', 'choice', 'environment'])

export function hasWorkflowDispatch(yamlText: string): boolean {
  try {
    const doc = parseYaml(yamlText) as RawWorkflow
    return extractDispatchBlock(doc) !== undefined
  } catch {
    return false
  }
}

export function parseWorkflowInputs(yamlText: string): WorkflowInputSchema[] {
  let doc: RawWorkflow
  try {
    doc = parseYaml(yamlText) as RawWorkflow
  } catch {
    return []
  }
  const dispatch = extractDispatchBlock(doc)
  if (!dispatch || typeof dispatch !== 'object') return []

  const inputs = (dispatch as { inputs?: Record<string, RawInput> }).inputs
  if (!inputs || typeof inputs !== 'object') return []

  const schemas: WorkflowInputSchema[] = []
  for (const [name, raw] of Object.entries(inputs)) {
    schemas.push(normalize(name, raw ?? {}))
  }
  return schemas
}

function extractDispatchBlock(doc: RawWorkflow): unknown {
  if (!doc || typeof doc !== 'object') return undefined
  const on = (doc as { on?: unknown }).on
  if (on === 'workflow_dispatch' || (Array.isArray(on) && on.includes('workflow_dispatch'))) {
    return {} // declared but no inputs
  }
  if (on && typeof on === 'object') {
    const block = (on as Record<string, unknown>)['workflow_dispatch']
    if (block === null) return {}
    if (block !== undefined) return block
  }
  return undefined
}

function normalize(name: string, raw: RawInput): WorkflowInputSchema {
  const declaredType = typeof raw.type === 'string' ? raw.type.toLowerCase() : undefined
  const type: InputType = declaredType && VALID_TYPES.has(declaredType as InputType) ? (declaredType as InputType) : 'string'
  const result: WorkflowInputSchema = {
    name,
    type,
    description: raw.description,
    required: raw.required === true,
  }
  if (raw.default !== undefined && raw.default !== null) {
    result.default = String(raw.default)
  }
  if (Array.isArray(raw.options)) {
    result.options = raw.options.map((o) => String(o))
  }
  return result
}

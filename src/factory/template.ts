const PLACEHOLDER_PATTERN = /\{\{\s*([^{}\s]*)\s*\}\}/g;

export const TEMPLATE_VARIABLES = ["task"] as const;

export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export type TemplateValues = Readonly<Record<TemplateVariable, string>>;

export function listPlaceholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1] ?? "");
}

export function isTemplateVariable(name: string): name is TemplateVariable {
  return (TEMPLATE_VARIABLES as readonly string[]).includes(name);
}

export function usesVariable(template: string, variable: TemplateVariable): boolean {
  return listPlaceholders(template).includes(variable);
}

export function renderTemplate(template: string, values: TemplateValues): string {
  return template.replace(PLACEHOLDER_PATTERN, (placeholder, name: string) =>
    isTemplateVariable(name) ? values[name] : placeholder,
  );
}

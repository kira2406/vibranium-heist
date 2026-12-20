import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import type { ValidationIssue } from "../core/types.js";
import type { BuilderIo } from "./io.js";

function formatAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || "/",
    message: e.message ? `${e.message}` : "schema validation error"
  }));
}

export async function validateAgainstSchemaIo(
  data: unknown,
  schemaPath: string,
  io: BuilderIo
): Promise<ValidationIssue[]> {
  const schema = await io.readJson<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(data);
  return ok ? [] : formatAjvErrors(validate.errors);
}

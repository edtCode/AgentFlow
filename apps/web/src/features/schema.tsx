import { useState, type ReactNode } from 'react';
import { Button, Problem, formError } from '../components/ui';

export type JsonObject = Record<string, unknown>;
export type FieldSchema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, FieldSchema>;
  required?: string[];
  items?: FieldSchema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  description?: string;
  anyOf?: FieldSchema[];
  oneOf?: FieldSchema[];
};
export function object(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function resolve(schema: FieldSchema, root: FieldSchema) {
  const seen = new Set<string>();
  while (schema.$ref?.startsWith('#/') && !seen.has(schema.$ref)) {
    seen.add(schema.$ref);
    const target = schema.$ref
      .slice(2)
      .split('/')
      .reduce<unknown>(
        (current, key) =>
          object(current) &&
          Object.hasOwn(
            current,
            key.replaceAll('~1', '/').replaceAll('~0', '~'),
          )
            ? current[key.replaceAll('~1', '/').replaceAll('~0', '~')]
            : undefined,
        root,
      );
    if (!object(target)) break;
    schema = target;
  }
  return schema;
}
export function isReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\{\{(?:trigger\.input|nodes\.[\w-]+\.output)(?:\.[\w-]+)*\}\}$/.test(
      value,
    )
  );
}
export function replaceField(value: JsonObject, key: string, next: unknown) {
  const result = { ...value };
  if (next === undefined) delete result[key];
  else
    Object.defineProperty(result, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  return result;
}
export function parseObject(text: string) {
  const parsed: unknown = JSON.parse(text);
  if (!object(parsed)) throw formError('Enter a JSON object.');
  return parsed;
}
export function JsonInput({
  title,
  value,
  onChange,
  objectOnly = false,
  onDraft,
}: {
  title: string;
  value: unknown;
  onChange: (value: unknown) => void;
  objectOnly?: boolean;
  onDraft?: (dirty: boolean) => void;
}) {
  const canonical = JSON.stringify(value ?? (objectOnly ? {} : null), null, 2);
  const [draft, setDraft] = useState<{ baseline: string; text: string }>();
  const [error, setError] = useState<unknown>();
  const text = draft?.baseline === canonical ? draft.text : canonical;
  return (
    <div className="stack">
      <label>
        {title}
        <textarea
          className="mono"
          spellCheck={false}
          rows={7}
          value={text}
          onChange={(event) => {
            setDraft({ baseline: canonical, text: event.target.value });
            onDraft?.(event.target.value !== canonical);
          }}
        />
      </label>
      <Button
        disabled={text === canonical}
        onClick={() => {
          try {
            onChange(objectOnly ? parseObject(text) : JSON.parse(text));
            setDraft(undefined);
            setError(undefined);
            onDraft?.(false);
          } catch {
            setError(
              formError(
                objectOnly ? 'Enter a valid JSON object.' : 'Enter valid JSON.',
              ),
            );
          }
        }}
      >
        Apply JSON
      </Button>
      <Problem error={error} />
    </div>
  );
}

export function SchemaFields({
  schema,
  value,
  change,
  references = [],
}: {
  schema: FieldSchema;
  value: JsonObject;
  change: (value: JsonObject) => void;
  references?: string[];
}) {
  const resolved = resolve(schema, schema);
  if (!resolved.properties)
    return (
      <p className="muted">Use Advanced JSON to edit this configuration.</p>
    );
  return (
    <Field
      name="Configuration"
      schema={resolved}
      root={schema}
      value={value}
      change={(next) => {
        if (object(next)) change(next);
      }}
      references={references}
      depth={0}
    />
  );
}
function Field({
  name,
  schema,
  root,
  value,
  change,
  references,
  depth,
  required,
}: {
  name: string;
  schema: FieldSchema;
  root: FieldSchema;
  value: unknown;
  change: (value: unknown) => void;
  references: string[];
  depth: number;
  required?: boolean;
}) {
  const [branch, setBranch] = useState<number>();
  const field = resolve(schema, root);
  const alternatives = field.oneOf ?? field.anyOf;
  const title = `${name}${required ? ' *' : ''}`;
  const current = value === undefined ? (field.default ?? field.const) : value;
  const options =
    field.enum ?? (field.const !== undefined ? [field.const] : undefined);
  let control: ReactNode;
  if (isReference(value))
    control = (
      <label>
        {title}
        <input
          value={value}
          onChange={(event) => change(event.target.value || undefined)}
        />
      </label>
    );
  else if (depth > 7 || field.$ref)
    control = <JsonInput title={title} value={value} onChange={change} />;
  else if (alternatives) {
    const variants = alternatives.map((entry) => resolve(entry, root));
    const matching = variants.findIndex((entry) => {
      if (object(current) && entry.properties) {
        return Object.entries(entry.properties).some(
          ([key, shape]) =>
            shape.const !== undefined && current[key] === shape.const,
        );
      }
      return (
        (entry.type === 'array' && Array.isArray(current)) ||
        ((entry.type === 'number' || entry.type === 'integer') &&
          typeof current === 'number') ||
        entry.type === typeof current
      );
    });
    const selected = branch ?? Math.max(0, matching);
    const alternative = alternatives[selected];
    control = (
      <div className="stack">
        <label>
          {title} format
          <select
            value={selected}
            onChange={(event) => {
              const index = Number(event.target.value);
              setBranch(index);
              const properties = variants[index]?.properties;
              if (properties) {
                const constants = Object.entries(properties).filter(
                  ([, shape]) => shape.const !== undefined,
                );
                if (constants.length)
                  change({
                    ...(object(current) ? current : {}),
                    ...Object.fromEntries(
                      constants.map(([key, shape]) => [key, shape.const]),
                    ),
                  });
              }
            }}
          >
            {alternatives.map((entry, index) => (
              <option value={index} key={index}>
                {String(
                  Object.values(resolve(entry, root).properties ?? {}).find(
                    (shape) => shape.const !== undefined,
                  )?.const ??
                    resolve(entry, root).type ??
                    `Option ${index + 1}`,
                )}
              </option>
            ))}
          </select>
        </label>
        {alternative && (
          <Field
            name={name}
            schema={alternative}
            root={root}
            value={value}
            change={change}
            references={[]}
            depth={depth + 1}
          />
        )}
      </div>
    );
  } else if (field.properties) {
    const record = object(current) ? current : {};
    control = (
      <fieldset className={depth ? 'schema-group' : 'stack'}>
        {depth ? <legend>{title}</legend> : null}
        {Object.entries(field.properties).map(([key, subschema]) => (
          <Field
            key={key}
            name={key}
            schema={subschema}
            root={root}
            value={record[key]}
            change={(next) => change(replaceField(record, key, next))}
            references={references}
            depth={depth + 1}
            required={field.required?.includes(key)}
          />
        ))}
      </fieldset>
    );
  } else if (options)
    control = (
      <label>
        {title}
        <select
          value={current === undefined ? '' : JSON.stringify(current)}
          onChange={(event) =>
            change(
              event.target.value ? JSON.parse(event.target.value) : undefined,
            )
          }
        >
          <option value="">Select…</option>
          {options.map((option) => (
            <option key={JSON.stringify(option)} value={JSON.stringify(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      </label>
    );
  else if (field.type === 'boolean')
    control = (
      <label>
        {title}
        <select
          value={current === undefined ? '' : String(current)}
          onChange={(event) =>
            change(
              event.target.value ? event.target.value === 'true' : undefined,
            )
          }
        >
          <option value="">Unset</option>
          <option>true</option>
          <option>false</option>
        </select>
      </label>
    );
  else if (field.type === 'number' || field.type === 'integer')
    control = (
      <label>
        {title}
        <input
          type="number"
          step={field.type === 'integer' ? 1 : 'any'}
          min={field.minimum}
          max={field.maximum}
          value={typeof current === 'number' ? current : ''}
          onChange={(event) =>
            change(event.target.value ? event.target.valueAsNumber : undefined)
          }
        />
      </label>
    );
  else if (field.type === 'string')
    control = (
      <label>
        {title}
        {/instruction|prompt|template/i.test(name) ? (
          <textarea
            rows={3}
            minLength={field.minLength}
            maxLength={field.maxLength}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => change(event.target.value)}
          />
        ) : (
          <input
            minLength={field.minLength}
            maxLength={field.maxLength}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => change(event.target.value)}
          />
        )}
      </label>
    );
  else if (field.type === 'array' && field.items) {
    const items = Array.isArray(current) ? current : [];
    const itemSchema = field.items;
    control = (
      <fieldset className="schema-group">
        <legend>{title}</legend>
        {items.map((item: unknown, index) => (
          <div className="stack" key={index}>
            <Field
              name={`Item ${index + 1}`}
              schema={itemSchema}
              root={root}
              value={item}
              change={(next) =>
                change(
                  items.map((old: unknown, i) =>
                    i === index ? (next ?? null) : old,
                  ),
                )
              }
              references={references}
              depth={depth + 1}
            />
            <Button
              variant="ghost"
              onClick={() => change(items.filter((_, i) => i !== index))}
            >
              Remove item {index + 1}
            </Button>
          </div>
        ))}
        <Button
          onClick={() =>
            change([
              ...items,
              itemSchema.default ?? (itemSchema.type === 'string' ? '' : {}),
            ])
          }
        >
          Add item
        </Button>
      </fieldset>
    );
  } else control = <JsonInput title={title} value={value} onChange={change} />;
  return (
    <div className="schema-field">
      {control}
      {field.description && <small>{field.description}</small>}
      {depth > 0 && references.length > 0 && (
        <label className="ref-picker">
          <span className="sr-only">Insert reference for {name}</span>
          <select
            value=""
            onChange={(event) => {
              if (event.target.value) change(event.target.value);
            }}
          >
            <option value="">Insert whole-value reference</option>
            {references.map((ref) => (
              <option key={ref}>{ref}</option>
            ))}
          </select>
        </label>
      )}
      {depth > 0 && value !== undefined && !required && (
        <Button variant="ghost" onClick={() => change(undefined)}>
          Unset {name}
        </Button>
      )}
    </div>
  );
}

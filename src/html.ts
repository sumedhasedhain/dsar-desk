/** Markup that is already safe. Only `html` makes it, so plain strings are always escaped. */
export class Markup {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
}

type Child = Markup | string | number | null | undefined | false | readonly Child[];

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function render(child: Child): string {
  if (child === null || child === undefined || child === false) return '';
  if (child instanceof Markup) return child.value;
  if (typeof child === 'object') return child.map(render).join('');
  return String(child).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** Tagged template. Attribute values must be quoted in the template for the escaping to hold. */
export const html = (strings: TemplateStringsArray, ...children: Child[]) =>
  new Markup(strings.reduce((out, s, i) => out + render(children[i - 1]) + s));

/** ` name` when true, nothing otherwise. For boolean attributes. */
export const flag = (name: 'checked' | 'selected' | 'required', on: boolean) =>
  on ? new Markup(` ${name}`) : '';

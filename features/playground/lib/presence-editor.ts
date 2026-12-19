import type { editor, IDisposable } from "monaco-editor";
import type { Awareness } from "y-protocols/awareness";

let nextStyleScope = 0;

function attachPresenceStyles(target: editor.IStandaloneCodeEditor, model: editor.ITextModel, awareness: Awareness) {
  // Monaco rewrites the view's classes on focus changes and replaces the view
  // when switching models. The outer editor container survives both.
  const container = target.getContainerDomNode();
  const scopeAttribute = `data-liveide-presence-${++nextStyleScope}`;
  const scope = `[${scopeAttribute}]`;
  const style = container.ownerDocument.createElement("style");
  container.setAttribute(scopeAttribute, "");
  container.append(style);

  const render = () => {
    const rules: string[] = [];
    if (target.getModel() === model) {
      for (const [id, state] of awareness.getStates()) {
        if (id === awareness.clientID || !Number.isSafeInteger(id) || id < 0) continue;

        const { color, name } = state.user ?? {};
        const accent = typeof color === "string" && /^#[\da-f]{6}$/i.test(color) ? color : "#94a3b8";
        const displayName = typeof name === "string" ? name.trim() : "";
        // CSS-escape each code point so awareness names can only produce text.
        const label = Array.from(displayName || "Collaborator").slice(0, 40)
          .map(character => {
            const codePoint = character.codePointAt(0)!;
            return codePoint < 32 || codePoint === 127 ? " " : `\\${codePoint.toString(16)} `;
          }).join("");
        const caret = `${scope} .yRemoteSelectionHead-${id}`;
        rules.push(`
          ${scope} .yRemoteSelection-${id} { background-color: ${accent}55; }
          ${caret} { display: inline-block; width: 0; height: 1em; position: relative; vertical-align: text-bottom; pointer-events: none; }
          ${caret}::before { content: ""; position: absolute; left: 0; top: 0; height: 100%; border-left: 2px solid ${accent}; }
          ${caret}::after { content: "${label}"; position: absolute; left: 2px; top: 0; z-index: 1; padding: 1px 4px; background: ${accent}; color: #111827; font: 11px/14px system-ui, sans-serif; white-space: nowrap; }
        `);
      }
    }
    const css = rules.join("\n");
    if (style.textContent !== css) style.textContent = css;
  };

  const modelListener = target.onDidChangeModel(render);
  awareness.on("change", render);
  render();
  return {
    dispose() {
      awareness.off("change", render);
      modelListener.dispose();
      container.removeAttribute(scopeAttribute);
      style.remove();
    },
  };
}

/** Own the cursor resources y-monaco 0.1 does not dispose itself. */
export function createPresenceEditor(target: editor.IStandaloneCodeEditor, presence?: { model: editor.ITextModel; awareness: Awareness }) {
  let styles = presence && attachPresenceStyles(target, presence.model, presence.awareness);
  const listeners: IDisposable[] = [];
  let decorations: string[] = [];
  let decorating = false;
  const wrapped = new Proxy(target, {
    get(object, property) {
      if (property === "onDidChangeCursorSelection") return (...args: Parameters<typeof target.onDidChangeCursorSelection>) => {
        const [callback, thisArgs] = args;
        const listener = target.onDidChangeCursorSelection(event => {
          // Decoration changes can synchronously move the cursor. Publishing
          // that transient move would recursively render awareness decorations.
          if (!decorating) callback.call(thisArgs, event);
        });
        listeners.push(listener); return listener;
      };
      if (property === "deltaDecorations") return (...args: Parameters<typeof target.deltaDecorations>) => {
        decorating = true;
        try { decorations = target.deltaDecorations(...args); return decorations; }
        finally { decorating = false; }
      };
      const value = Reflect.get(object, property, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
  return { editor: wrapped, dispose: () => {
    styles?.dispose();
    styles = undefined;
    listeners.splice(0).forEach(listener => listener.dispose());
    const model = target.getModel();
    if (decorations.length && model && !model.isDisposed()) target.deltaDecorations(decorations, []);
    decorations = [];
  } };
}

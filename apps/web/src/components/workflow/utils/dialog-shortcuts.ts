const dialog =
  'dialog[open], [role="dialog"], [role="alertdialog"], [data-open-pencil-overlay="open"], [data-editor-overlay="open"]';

export function hasOpenDialog(target: EventTarget | null) {
  return Boolean(
    (target instanceof Element && target.closest(dialog)) ||
      document.querySelector(dialog),
  );
}

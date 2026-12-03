const dialogCleanups = new WeakMap();
export const vDialogFocus = {
  mounted(dialog) {
    const opener = document.activeElement;
    const controls = () => [...dialog.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]')]
      .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length);
    function keepFocus(event) {
      if (!dialog.contains(event.target)) dialog.focus();
    }
    function trapTab(event) {
      if (event.key !== 'Tab') return;
      const items = controls();
      const index = items.indexOf(document.activeElement);
      if (index === -1 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (items[event.shiftKey ? items.length - 1 : 0] ?? dialog).focus();
      }
    }
    dialog.addEventListener('keydown', trapTab);
    document.addEventListener('focusin', keepFocus);
    dialog.focus();
    dialogCleanups.set(dialog, () => {
      dialog.removeEventListener('keydown', trapTab);
      document.removeEventListener('focusin', keepFocus);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  },
  beforeUnmount(dialog) { dialogCleanups.get(dialog)?.(); },
};

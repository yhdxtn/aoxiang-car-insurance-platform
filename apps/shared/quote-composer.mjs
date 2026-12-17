export function submitComposerOnEnter(event, submit) {
  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.isComposing ||
    event.keyCode === 229 ||
    ((event.altKey || event.metaKey) && !event.ctrlKey)
  )
    return false;

  event.preventDefault();
  submit();
  return true;
}

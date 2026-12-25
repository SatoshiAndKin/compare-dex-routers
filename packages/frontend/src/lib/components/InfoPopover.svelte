<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    label,
    children,
    icon,
    iconOnly = true,
    hover = true,
    wide = false,
  }: {
    label: string;
    children: Snippet<[() => void]>;
    icon?: Snippet;
    iconOnly?: boolean;
    hover?: boolean;
    wide?: boolean;
  } = $props();
  const id = $props.id();
  let wrapper: HTMLSpanElement;
  let trigger: HTMLButtonElement;
  let hovered = $state(false);
  let pinned = $state(false);
  const open = $derived(hovered || pinned);
  let above = $state(false);

  function dismiss() {
    hovered = false;
    pinned = false;
  }

  function closeAndFocusTrigger() {
    dismiss();
    trigger.focus();
  }

  function handleEscape(event: KeyboardEvent) {
    if (event.key !== "Escape" || !open) return;
    // On touch devices the dialog can retain focus while its popover is open.
    if (
      wrapper.contains(document.activeElement) ||
      (pinned && wrapper.closest('[role="dialog"]'))
    ) {
      event.stopPropagation();
      closeAndFocusTrigger();
    } else dismiss();
  }
  function choosePosition() {
    above = trigger.getBoundingClientRect().top > window.innerHeight / 2;
  }

  export function show() {
    trigger.focus();
    pin();
  }

  function pin() {
    choosePosition();
    pinned = true;
  }
</script>

<svelte:window
  onkeydowncapture={handleEscape}
  onpointerdown={(event) => {
    if (open && !wrapper.contains(event.target as Node)) dismiss();
  }}
/>

<span
  role="group"
  class="info-control"
  bind:this={wrapper}
  onpointerenter={(event) => {
    if (hover && event.pointerType === "mouse") {
      choosePosition();
      hovered = true;
    }
  }}
  onpointerleave={() => (hovered = false)}
  onfocusout={(event) => {
    if (!wrapper.contains(event.relatedTarget as Node | null)) dismiss();
  }}
>
  <button
    type="button"
    class={["info-trigger", iconOnly ? "icon-button" : "trade-button"]}
    bind:this={trigger}
    aria-label={label}
    aria-expanded={open}
    aria-controls={id}
    onclick={() => {
      if (pinned) dismiss();
      else pin();
    }}
  >
    {#if icon}{@render icon()}{:else}<span class="info-icon" aria-hidden="true">i</span>{/if}
  </button>
  <span class="info-popover" class:above class:wide {id} hidden={!open}>
    {@render children(closeAndFocusTrigger)}
  </span>
</span>

<style>
  .info-control {
    display: inline-flex;
    align-items: center;
    vertical-align: middle;
  }
  .info-trigger {
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
  }
  .info-trigger.icon-button {
    display: grid;
    place-items: center;
    background: transparent;
    color: var(--text-muted);
  }
  .info-trigger:hover,
  .info-trigger[aria-expanded="true"] {
    color: var(--text);
    background: var(--bg-hover);
  }
  .info-icon {
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    border: 1px solid currentColor;
    border-radius: 50%;
    font: 600 0.875rem/1 system-ui;
    text-transform: none;
    letter-spacing: 0;
  }
  .info-popover {
    position: absolute;
    z-index: 110;
    inset-inline-end: 0;
    inset-block-start: 100%;
    display: grid;
    gap: 0.45rem;
    width: min(22rem, 100%);
    max-height: 45dvh;
    overflow-y: auto;
    padding: 0.75rem;
    border: 1px solid var(--border);
    background: var(--bg-card);
    color: var(--text);
    box-shadow: 0 4px 16px #0003;
    overflow-wrap: anywhere;
    font: 0.8125rem/1.45 system-ui;
    text-align: start;
    letter-spacing: 0;
    text-transform: none;
  }
  .info-popover.wide {
    width: min(28rem, 100%);
  }
  @media (max-width: 600px) {
    .info-popover.wide {
      left: 50%;
      right: auto;
      width: calc(100vw - 1rem);
      transform: translateX(-50%);
    }
  }
  .info-popover.above {
    inset-block-start: auto;
    inset-block-end: 100%;
  }
</style>

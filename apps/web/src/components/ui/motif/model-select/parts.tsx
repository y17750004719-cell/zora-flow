"use client";

import { cn } from "@/lib/utils";
import { Check, Search, Sparkles } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ProviderLogo } from "../provider-logo";
import { usePrefersReducedMotion } from "../use-prefers-reduced-motion";
import { ModelSelectContext, useModelSelect } from "./context";
import type { ModelSelectGroup, ModelSelectOption } from "./types";

function ProviderGlyph({ group }: { group: ModelSelectGroup }) {
  return group.provider ? (
    <ProviderLogo {...group.provider} inferFromProtocol fallback="initial" />
  ) : (
    <Sparkles aria-hidden="true" className="size-4 shrink-0" />
  );
}

function ModelSelectItem({ model }: { model: ModelSelectOption }) {
  const { selected: selectedId, onSelect, navigate } = useModelSelect();
  const selected = selectedId === model.id;
  const details = useId();
  return (
    <button
      type="button"
      data-slot="model-select-item"
      aria-label={model.name}
      aria-pressed={selected}
      aria-describedby={model.description || model.meta ? details : undefined}
      disabled={model.disabled}
      onClick={() => onSelect(model.id)}
      onKeyDown={navigate}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:bg-muted focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
        selected && "bg-foreground/10 font-medium text-foreground dark:bg-card",
      )}
    >
      {model.icon}
      <span className="min-w-0 flex-1 break-words">
        <span>{model.name}</span>
        {(model.description || model.meta) && (
          <span id={details} className="text-muted-foreground">
            {model.meta && (
              <span className="ml-1.5 rounded bg-muted px-1 text-[10px]">
                {model.meta}
              </span>
            )}
            {model.description && (
              <span className="block text-[11px]">{model.description}</span>
            )}
          </span>
        )}
      </span>
      {selected && (
        <Check
          aria-hidden="true"
          data-slot="model-select-check"
          className="size-3.5 shrink-0"
        />
      )}
    </button>
  );
}

function matchesQuery(
  model: ModelSelectOption,
  group: ModelSelectGroup,
  query: string,
) {
  return [
    model.name,
    model.id,
    model.description,
    group.label,
    group.provider?.provider,
    group.provider?.providerId,
    ...(model.keywords ?? []),
  ].some((field) => field?.toLowerCase().includes(query));
}

function sectionsInList(viewport: HTMLDivElement) {
  return Array.from(viewport.querySelectorAll<HTMLElement>("[data-section]"));
}

function scrollToSection(
  viewport: HTMLDivElement,
  id: string,
  reduceMotion: boolean,
) {
  const target = sectionsInList(viewport).find(
    (section) => section.dataset.section === id,
  );
  if (!target) return;
  const top =
    viewport.scrollTop +
    target.getBoundingClientRect().top -
    viewport.getBoundingClientRect().top;
  if (typeof viewport.scrollTo === "function") {
    viewport.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
  } else {
    viewport.scrollTop = top;
  }
}

export function ModelSelectPanel({
  groups,
  leadingOption,
  selected,
  emptyLabel,
  warning,
  footer,
  search,
  onSelect,
}: {
  groups: readonly ModelSelectGroup[];
  leadingOption: ModelSelectOption | undefined;
  selected: string | null | undefined;
  emptyLabel: string;
  warning: ReactNode;
  footer?: ReactNode;
  search: RefObject<HTMLInputElement | null>;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeSection, setActiveSection] = useState<string>();
  const pendingSection = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const index = useRef<HTMLFieldSetElement>(null);
  const reduceMotion = usePrefersReducedMotion();
  const term = query.trim().toLowerCase();
  const recommendedSectionId = useId();
  const providers = groups.filter(({ models }) => models.length > 0);
  const recommended = providers.flatMap(({ models }) =>
    models.filter((model) => model.recommended),
  );
  const browseSections = providers.flatMap((group) => {
    const models = group.models.filter((model) => !model.recommended);
    return models.length ? [{ ...group, models }] : [];
  });
  if (recommended.length) {
    browseSections.unshift({
      id: recommendedSectionId,
      label: "推荐",
      models: recommended,
    });
  }
  const sections = term
    ? providers.flatMap((group) => {
        const models = group.models.filter((model) =>
          matchesQuery(model, group, term),
        );
        return models.length ? [{ ...group, models }] : [];
      })
    : browseSections;
  const showIndex = providers.length > 1 && browseSections.length > 1;
  const currentSection = term ? undefined : (activeSection ?? sections[0]?.id);

  useLayoutEffect(() => {
    if (query || pendingSection.current === null || !list.current) return;
    const id = pendingSection.current;
    pendingSection.current = null;
    scrollToSection(list.current, id, reduceMotion);
  }, [query, reduceMotion]);

  useLayoutEffect(() => {
    if (currentSection === undefined) return;
    const button = index.current?.querySelector("button[aria-current='true']");
    button?.scrollIntoView?.({ block: "nearest" });
  }, [currentSection]);

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || !list.current) return;
    const key = event.key;
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Enter"].includes(key)) return;
    const options = Array.from(
      list.current.querySelectorAll<HTMLButtonElement>(
        "[data-slot='model-select-item']:enabled",
      ),
    );
    if (!options.length) return;
    const current = options.findIndex(
      (option) => option === event.currentTarget,
    );
    if ((key === "Home" || key === "End") && current < 0) return;
    if (key === "Enter" && current >= 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Enter") {
      const firstMatch = term
        ? options.find((option) => option.closest("[data-section]"))
        : options[0];
      firstMatch?.click();
      return;
    }
    const last = options.length - 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? last
          : key === "ArrowDown"
            ? (current + 1) % options.length
            : current <= 0
              ? last
              : current - 1;
    options[next]?.focus();
  }

  return (
    <ModelSelectContext.Provider value={{ selected, onSelect, navigate }}>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
        <Search
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <input
          ref={search}
          type="search"
          aria-label="搜索模型"
          placeholder="搜索模型或供应商"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveSection(undefined);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={navigate}
          className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground focus-visible:placeholder:text-foreground/65"
        />
      </div>
      {warning}
      <div className="flex min-h-0">
        <div
          ref={list}
          data-slot="model-select-list"
          className="no-scrollbar min-w-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
          onScroll={(event) => {
            if (term) return;
            const viewport = event.currentTarget;
            const top = viewport.getBoundingClientRect().top;
            const sections = sectionsInList(viewport);
            const atBottom =
              viewport.scrollTop > 0 &&
              viewport.scrollHeight -
                viewport.clientHeight -
                viewport.scrollTop <=
                1;
            const section = atBottom
              ? sections.at(-1)
              : [...sections]
                  .reverse()
                  .find(
                    (section) => section.getBoundingClientRect().top - top <= 8,
                  );
            setActiveSection((section ?? sections[0])?.dataset.section);
          }}
        >
          {leadingOption && <ModelSelectItem model={leadingOption} />}
          {sections.map((group) => (
            <section
              data-section={group.id}
              key={group.id}
              className="pb-1 last:pb-0"
            >
              <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-muted-foreground">
                <ProviderGlyph group={group} />
                <span className="break-all">{group.label}</span>
              </div>
              {group.models.map((model) => (
                <ModelSelectItem key={model.id} model={model} />
              ))}
            </section>
          ))}
          {!sections.length && (
            <output className="block px-2 py-3 text-xs text-muted-foreground">
              {emptyLabel}
            </output>
          )}
        </div>
        {showIndex && (
          <fieldset
            ref={index}
            aria-label="供应商索引"
            className="no-scrollbar hidden w-10 shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain border-l border-border py-1.5 @[300px]/model-select:flex"
          >
            {browseSections.map((group) => (
              <button
                key={group.id}
                type="button"
                aria-label={group.label}
                title={group.label}
                aria-current={group.id === currentSection || undefined}
                className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-ring aria-[current=true]:bg-muted aria-[current=true]:text-foreground"
                onClick={() => {
                  setActiveSection(group.id);
                  if (query) {
                    pendingSection.current = group.id;
                    setQuery("");
                  } else if (list.current) {
                    scrollToSection(list.current, group.id, reduceMotion);
                  }
                }}
              >
                <ProviderGlyph group={group} />
              </button>
            ))}
          </fieldset>
        )}
      </div>
      {footer}
    </ModelSelectContext.Provider>
  );
}

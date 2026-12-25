export const WarpFindJunkStyles = `
/* Search is a full-width tool inside LuCI's tunnel form. */
.cbi-value:not(.hidden):has(> .cbi-value-field > .fkp-warp-search-option) {
    display: block;
}

.cbi-value:has(> .cbi-value-field > .fkp-warp-search-option) > .cbi-value-title,
.cbi-value-field:has(> .fkp-warp-search-option) > .cbi-value-description {
    display: none;
}

.cbi-value > .cbi-value-field:has(> .fkp-warp-search-option) {
    display: block;
    box-sizing: border-box;
    float: none;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    margin: 0;
    padding-inline: 0;
}

.cbi-value > .cbi-value-field > .fkp-warp-search-option,
.fkp-warp-search-option {
    container: warp-search / inline-size;
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    flex: 1 1 100%;
    grid-column: 1 / -1;
    grid-row: auto;
    justify-self: stretch;
    padding-block: 0.75rem;
}

.fkp-warp-search-option [hidden] {
    display: none !important;
}

.fkp-warp-search__header,
.fkp-warp-search__actions,
.fkp-warp-search__footer {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
}

.fkp-warp-search__header,
.fkp-warp-search__footer {
    justify-content: space-between;
}

.fkp-warp-search-option .fkp-warp-search__header > h4 {
    margin: 0;
    font-size: 1em;
    font-weight: 600;
    color: inherit;
}

.fkp-warp-search-option .cbi-button {
    max-width: 100%;
    margin: 0;
    white-space: normal;
}

.fkp-warp-search-option .fkp-warp-search__hint {
    margin: 0;
    color: var(--text-color-medium, inherit);
    line-height: 1.5;
    overflow-wrap: anywhere;
}

.fkp-warp-search-option > .fkp-warp-search__hint {
    max-width: 75ch;
    margin-block: 0.5rem 1rem;
}

.fkp-warp-search {
    display: grid;
    gap: 1rem;
    min-width: 0;
}

.fkp-warp-search__fields,
.fkp-warp-search__domains {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: end;
    gap: 1rem;
}

.fkp-warp-search-option .fkp-warp-search__field {
    display: grid;
    align-self: stretch;
    align-content: space-between;
    gap: 0.375rem;
    min-width: 0;
    margin: 0;
    white-space: normal;
    line-height: 1.4;
}

.fkp-warp-search-option .fkp-warp-search__field > :is(input, select) {
    box-sizing: border-box;
    width: 100% !important;
    max-width: 100%;
    min-width: 0;
    min-height: 2.75rem;
    margin: 0;
}

.fkp-warp-search-option :is(button, input, select):focus-visible {
    outline: 2px solid var(--primary-color-medium, #0075db);
    outline-offset: 2px;
}

.fkp-warp-search__output {
    display: grid;
    gap: 0.75rem;
    min-width: 0;
}

.fkp-warp-search__status {
    display: grid;
    gap: 0.375rem;
    padding-block: 0.75rem;
    border-block-start: 1px solid var(--border-color-low, #8886);
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
}

.fkp-warp-search__status > progress {
    display: block;
    width: 100%;
    height: 0.375rem;
    margin-block: 0.25rem;
    accent-color: var(--primary-color-medium, #0075db);
}

.fkp-warp-search__attempts {
    display: grid;
    grid-auto-rows: max-content;
    align-content: start;
    gap: 0.375rem;
    min-width: 0;
    max-height: 20rem;
    overflow-y: auto;
    padding: 0.25rem;
    scrollbar-gutter: stable;
}

.fkp-warp-search-option .fkp-warp-search__attempt {
    display: grid;
    grid-template-columns: 2.25em minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.375rem 0.75rem;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    min-height: 2.75rem;
    height: auto;
    margin: 0;
    padding: 0.75rem;
    border: 1px solid var(--border-color-low, #8886);
    border-radius: 0.375rem;
    background: transparent;
    color: inherit;
    font: inherit;
    line-height: 1.4;
    text-align: start;
    text-transform: none;
    white-space: normal;
    box-shadow: none;
    cursor: pointer;
    opacity: 1;
}

.fkp-warp-search__attempt:hover:not(:disabled) {
    background: color-mix(in srgb, currentColor 5%, transparent);
}

.fkp-warp-search__attempt[data-best="true"] {
    border-inline-start: 3px solid var(--success-color-medium, #299764);
}

.fkp-warp-search__attempt[aria-pressed="true"] {
    border-color: var(--primary-color-medium, #0075db);
    background: color-mix(in srgb, var(--primary-color-medium, #0075db) 10%, transparent);
}

.fkp-warp-search__attempt:disabled {
    cursor: default;
}

.fkp-warp-search__number {
    align-self: start;
    grid-row: span 2;
    color: var(--text-color-medium, inherit);
    font-variant-numeric: tabular-nums;
}

.fkp-warp-search__signature {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.25rem 0.5rem;
    min-width: 0;
    overflow-wrap: anywhere;
}

.fkp-warp-search__signature > strong {
    font-weight: 600;
}

.fkp-warp-search__signature > span,
.fkp-warp-search__parameters,
.fkp-warp-search__latency,
.fkp-warp-search__diagnostic {
    color: var(--text-color-medium, inherit);
    overflow-wrap: anywhere;
}

.fkp-warp-search__parameters {
    grid-column: 2;
    grid-row: 2;
    font-variant-numeric: tabular-nums;
}

.fkp-warp-search__score {
    grid-column: 3;
    grid-row: 1;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

.fkp-warp-search__latency {
    grid-column: 3;
    text-align: end;
    font-size: 0.875em;
}

.fkp-warp-search__signature > .fkp-warp-search__badge {
    font-size: 0.875em;
    color: var(--primary-color-medium, #0075db);
}

.fkp-warp-search__diagnostic {
    grid-column: 2 / -1;
    font-size: 0.875em;
}

.fkp-warp-search__footer {
    padding-block-start: 0.75rem;
    border-block-start: 1px solid var(--border-color-low, #8886);
}

.fkp-warp-search__selection {
    font-variant-numeric: tabular-nums;
}

.fkp-warp-search-option .fkp-warp-search__message {
    margin: 0;
    line-height: 1.5;
    overflow-wrap: anywhere;
}

.fkp-warp-search__message:empty {
    display: none;
}

@container warp-search (min-width: 44rem) {
    .fkp-warp-search__attempt {
        grid-template-columns: 2.25em minmax(0, 1fr) auto auto;
    }

    .fkp-warp-search__parameters {
        grid-column: 3;
        grid-row: 1;
    }

    .fkp-warp-search__score,
    .fkp-warp-search__latency {
        grid-column: 4;
    }

    .fkp-warp-search__fields {
        grid-template-columns: minmax(0, 1.5fr) repeat(3, minmax(0, 1fr));
    }
}

@container warp-search (max-width: 28rem) {
    .fkp-warp-search__field:first-child,
    .fkp-warp-search__fields > .fkp-warp-search__field:last-child {
        grid-column: 1 / -1;
    }

    .fkp-warp-search__domains {
        grid-template-columns: minmax(0, 1fr);
    }

    .fkp-warp-search__attempt {
        column-gap: 0.5rem;
    }

    .fkp-warp-search__signature {
        grid-column: 2 / -1;
    }

    .fkp-warp-search__score {
        grid-row: 2;
    }
}
`;

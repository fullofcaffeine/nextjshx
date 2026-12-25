# Shared shadcn UI: native React, checked from Haxe

This private workspace is the design system shared by the examples. The shadcn,
Radix, cmdk, CVA, Tailwind, and Lucide implementations remain ordinary source
TSX. The parallel `haxe/showcase/ui` tree describes their precise Haxe surface.
A script generates most of it from the TypeScript types.

## Why this split?

Keeping shadcn components native preserves its normal copy-and-own workflow and
ecosystem updates. Closed Haxe props add compile-time checking for variants,
sizes, callbacks, form controls, command payloads, and polymorphic children.
There is no wrapper component at runtime.

| Native source | Haxe view | Benefit |
| --- | --- | --- |
| `src/components/ui/*.tsx` | `haxe/showcase/ui/*.hx` | exact props and callbacks |
| Radix Slot composition | `Slotted*` identities | exactly one element child |
| cmdk components | `Command.hx` | typed selection and focus surface |
| Lucide icons | `Icons.hx` | reviewed named exports |

In a vanilla Next app, application TSX imports these components directly. HXX
does the same after Haxe validates the markup, so emitted code still looks like
handwritten `<Button>`, `<SheetTrigger>`, or `<CommandItem>`.

## Change a component

1. Change the `.tsx` file.
2. Run `npm run bindings:ui:update` in the root folder. It writes the Haxe file
   of the component again.
3. Read the diff. Then run the tests below.

CI runs the generator again and compares the bytes, so the Haxe files always
match the components. The generator does not guess: it stops on a type that it
does not know and names the prop. Then make the type simpler in the component,
or name the prop under `omit` in [`ui-externs.json`](ui-externs.json) with a
reason. That file also lists the Haxe files that people still write by hand:
`Icons.hx`, `Separator.hx`, `Sheet.hx`, and `Slot.hx`.

React gives about 280 DOM props to each component. A generated type holds the
props of the component, the props of its HTML element, and a short list of
common DOM props such as `id`, `title`, and `onClick`.

## The same component contract in vanilla TSX

The native shadcn component remains the source of runtime truth:

```tsx
type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }

export function Button({ asChild, variant, size, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"
  return <Comp className={buttonVariants({ variant, size })} {...props} />
}
```

NextJsHx does not wrap or replace it. The precise Haxe declaration projects the
same variants, callbacks, refs, and polymorphic child rules into HXX so invalid
usage fails at the Haxe call site while the emitted import retains the canonical
native module and React identity.

The Haxe side is a zero-runtime declaration, not another component:

```haxe
typedef SlottedButtonProps = {
	@:ts.optional
	final ?variant:ButtonVariant;
	// ...
	final asChild:Bool;
	final children:Element;
}

@:jsRequire("@nextjshx/showcase-ui/button", "Button")
@:genes.jsxComponentProps("showcase.ui.Button.SlottedButtonProps")
extern class SlottedButton {}
```

This separate Haxe identity gives `asChild` an exact one-element child
contract. Both `UiButton` and `SlottedButton` still import the same native
`Button`, so Radix context and React identity are not duplicated.

## Verify it

```sh
npm run test:showcase-ui
```

The test compiles positive HXX, requires wrong props/callbacks/children to fail,
checks canonical TSX, and runs the native TypeScript and React lint contracts.

## Gotchas

- Do not change a generated Haxe file by hand. Change the component.
- `Slot`-backed components accept one React element, not arbitrary text or
  multiple children.
- Search text from cmdk is not automatically a trusted application command.

See [Radix/shadcn](../../docs/radix-shadcn.md) and
[cmdk](../../docs/cmdk.md) for the upgrade and ownership rules.

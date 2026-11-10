# FormField

Label, help and error around any control that does not bring its own (a `Switch`, a segmented choice, a picker), plus `FormStack`, the one-column form that spaces fields.

## Import

```tsx
import { FormField, FormStack } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### FormField

| Prop          | Type                              | Default   | Notes                                                       |
| ------------- | --------------------------------- | --------- | ----------------------------------------------------------- |
| `label`       | `ReactNode`                       | required  | what is being asked, in the owner's words                   |
| `description` | `ReactNode`                       | -         | one muted line; gloss a term here the first time it appears |
| `error`       | `ReactNode`                       | -         | what is wrong and how to fix it                             |
| `layout`      | `"stack" \| "row"`                | `"stack"` | `row` = label left, small control right                     |
| `optional`    | `boolean`                         | `false`   | adds "optional" after the label                             |
| `children`    | `ReactNode \| (ids) => ReactNode` | required  | `ids = { labelId, describedBy, invalid }`                   |
| `...rest`     | native `<div>` attributes         | -         | `ref` forwarded                                             |

### FormStack

Native `<form>` attributes (`onSubmit`, …). Always `noValidate`: show errors on the fields.

## Examples

```tsx
<FormStack onSubmit={save}>
  <Input label="Name" value={name} onChange={…} />
  <FormField
    label="Where it thinks"
    description="The program that runs the agent on your machine (its harness)."
  >
    <SegmentedControl options={harnesses} value={harness} onChange={setHarness} />
  </FormField>
  <RowGroup>
    <FormField layout="row" label="Can be asked directly" description="Shows up in your chats.">
      <Switch checked={direct} onChange={setDirect} />
    </FormField>
  </RowGroup>
</FormStack>
```

## Do / Don't

- Do: one column. Fields are required unless marked `optional`.
- Do: keep `Input`, `Textarea` and `Select` on their own `label`/`hint`/`error` props.
- Don't: use placeholder text as the label.
- Don't: show an error before the owner has tried to save or left the field.

## Theming hooks

Tokens: `--polvo-text`, `--polvo-text-muted`, `--polvo-danger`, `--polvo-space-*`, `--polvo-text-sm`.

| Class                                                      | Element |
| ---------------------------------------------------------- | ------- |
| `.polvo-form-field`, `--stack/--row/--invalid`             | root    |
| `.polvo-form-field__text/__label/__optional/__description` | text    |
| `.polvo-form-field__control/__error`                       | control |
| `.polvo-form-stack`                                        | form    |

## Accessibility

- The field is `role="group"` named by its label and described by description + error, so a control inside inherits both.
- The error is `role="alert"`.

// The event editor keeps HH:mm; this field owns only the text being typed.
// A segmented field would discard invalid input, so use the existing Input
// to keep an incomplete or invalid edit visible and prevent saving it.
import { batch, signal, View } from "nsh";
import { Input, cx, sizedBox } from "../../ui";
import { localeHourCycle } from "./time";
import { displayTimeInput, parseTimeInput } from "./timeInput";

interface TimeFieldProps {
  testID: string;
  accessibilityLabel: string;
  value: string;
  invalid?: boolean;
  onChange: (value: string) => void;
}

export function TimeField(props: TimeFieldProps) {
  const edit = signal<{ text: string; value: string } | null>(null);
  const shown = () => {
    const cycle = localeHourCycle();
    const draft = edit();
    return draft && draft.value === props.value ? draft.text : displayTimeInput(props.value, cycle);
  };
  function change(text: string) {
    const value = parseTimeInput(text) ?? text;
    batch(() => {
      edit.set({ text, value });
      props.onChange(value);
    });
  }
  return (
    <View class={cx(localeHourCycle() === "h12" ? sizedBox("w-[104px]", "w", 104)
      : sizedBox("w-[68px]", "w", 68), "shrink-0")}>
      <Input
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel}
        placeholder={localeHourCycle() === "h12" ? "h:mm AM/PM" : "HH:mm"}
        autoCorrect={false}
        value={shown()}
        invalid={props.invalid}
        onChange={(e) => change(e.value)}
        onBlur={() => edit.set(null)}
      />
    </View>
  );
}

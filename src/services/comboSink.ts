/** While a combo's earlier step is open, its result goes to the next step instead of being saved. */
type Sink = (file: Blob, name: string) => void;
let sink: Sink | null = null;
export const setComboSink = (next: Sink | null) => {
  sink = next;
};
export const comboSink = () => sink;

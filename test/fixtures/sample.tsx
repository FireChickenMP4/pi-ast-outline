import { useState } from "react";

export interface PanelProps {
	title: string;
	items: string[];
}

function useCount(initial: number): [number, () => void] {
	const [value, setValue] = useState(initial);
	return [value, () => setValue(value + 1)];
}

export function Panel({ title, items }: PanelProps) {
	const [count, bump] = useCount(0);
	return (
		<section>
			<h1>{title}</h1>
			<button onClick={bump}>{count}</button>
			<ul>
				{items.map(item => (
					<li key={item}>{item}</li>
				))}
			</ul>
		</section>
	);
}

export const Empty = () => <div />;

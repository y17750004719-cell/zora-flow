import type { SVGProps } from "react";

export function OpenPencilIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 3 4.5 12 12 21l7.5-9L12 3Z" />
      <path d="m12 3 2.5 9L12 21m-7.5-9h15" />
    </svg>
  );
}

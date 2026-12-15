import type { SVGProps } from "react";

type VihrenIconProps = SVGProps<SVGSVGElement> & {
  size?: number;
};

/**
 * Monochrome Vihren mountain-peaks mark styled to match Lucide stroke icons.
 */
function VihrenIcon({ size = 22, ...props }: VihrenIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M4.2 17.5 8.1 11.4l2.1 2.4" />
      <path d="M6.8 19.8 12 7.2l5.2 12.6" />
      <path d="M14.2 13.4 16.4 11l3.4 6.5" />
      <path d="M10.1 11.8 12 13.1l1.9-1.3" />
    </svg>
  );
}

export default VihrenIcon;

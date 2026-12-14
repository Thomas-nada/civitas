/** The link that opens a post sharing one circle. */

import type { Component } from "solid-js";

import type { Circle } from "~/domain/circle";
import kit from "~/ui/kit.module.css";
import { postHref, shareUrl } from "./share";

export const ShareButton: Component<{
  circle: Circle;
  keyStr: string;
  /** The post's words, ahead of the share link. */
  text: string;
  label: string;
}> = (props) => (
  <a
    href={postHref(props.text, shareUrl(props.circle, props.keyStr))}
    target="_blank"
    rel="noopener noreferrer"
    class={kit.button}
  >
    {props.label}
  </a>
);

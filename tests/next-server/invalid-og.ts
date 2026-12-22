import { ImageResponse } from "next/og";

new ImageResponse("text");
new ImageResponse(null as never, { renderer: "canvas" });

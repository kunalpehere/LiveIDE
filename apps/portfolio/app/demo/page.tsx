import starter from "../../generated/react-ts.json";
import { DemoWorkspace } from "./workspace";

export default function DemoPage() {
  return <DemoWorkspace starter={starter} />;
}

// 公開出力（キャンバス以外）のノードのセレクタ。CSS は文書の短い別名の下で、ノードの class を2回重ねて選ぶ。
import { nodeClassNames, pageScopeKey } from "@niho/web/core";

export const publicNodeClass = (document, nodeId) => nodeClassNames(document).get(nodeId);
export const publicNodeSelector = (document, nodeId) => {
  const name = publicNodeClass(document, nodeId);
  return `[data-nw-key="${pageScopeKey(document)}"] .${name}.${name}`;
};

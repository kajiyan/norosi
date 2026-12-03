import Ar from './Ar.json';
import Collection from './Collection.json';
import Common from './Common.json';
import Errors from './Errors.json';
import History from './History.json';
import Info from './Info.json';
import Item from './Item.json';
import MapMessages from './Map.json';
import Metadata from './Metadata.json';
import Mint from './Mint.json';
import NotFound from './NotFound.json';
import Shell from './Shell.json';

// One file per namespace so area PRs edit disjoint files.
const messages = {
  Ar,
  Collection,
  Common,
  Errors,
  History,
  Info,
  Item,
  Map: MapMessages,
  Metadata,
  Mint,
  NotFound,
  Shell,
};

export default messages;

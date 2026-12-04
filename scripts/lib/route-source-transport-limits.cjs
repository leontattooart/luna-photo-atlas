'use strict';
// Shared limit for both HTML preparation variants. It bounds the actual
// decoded bytes, not JavaScript string length and not AI input tokens.
const PAGE_BYTES=2*1024*1024,ROBOTS_BYTES=80000;
function pageLimit(value=PAGE_BYTES){
 if(!Number.isSafeInteger(value)||value<1||value>PAGE_BYTES)
   throw Error('Ungültiges Quellen-Größenlimit');
 return value;
}
function sizeError(){
 return Object.assign(Error('Quelle überschreitet Größenlimit'),{code:'SOURCE_BODY_LIMIT'});
}
module.exports={PAGE_BYTES,ROBOTS_BYTES,pageLimit,sizeError};

// Build-only. Pin the Electron project's JS implementation of pkgbuild's Bom,
// gzip/cpio and XAR: no remote dependencies or install scripts in the package.
const base=import.meta.resolve('@electron/osx-sign');
const {buildComponentPackage}=await import(new URL('./pkg-utils/pkg.js',base));
const {renderDistribution}=await import(new URL('./pkg-utils/distribution.js',base));
const {writeXar}=await import(new URL('./pkg-utils/xar.js',base));
const [app,output,identity,version,build,arch]=process.argv.slice(2);
const c=await buildComponentPackage({app,installLocation:'/Applications',
    // The temporary staging parent is 0700; never propagate it to /Applications.
    transformEntry:e=>e.path==='.'?{mode:0o775,uid:0,gid:80}:undefined});
if(c.identifier!==identity||c.version!==version||c.bundle.bundleVersion!==build||
   c.hostArchitectures!==arch||c.minimumSystemVersion!=='13.5'||c.scripts) throw Error('Unexpected component identity, architecture, version or scripts');
const rel='    <relocate>\n        <bundle id="'+identity+'"/>\n    </relocate>';
const defaultInfo=c.packageInfo.toString();
if(defaultInfo.split(rel).length!==2)throw Error('Upstream relocation policy changed');
const info=defaultInfo.replace(rel,'    <relocate/>').replace('overwrite-permissions="true"','overwrite-permissions="false"'); // Never locate/overwrite an old copy elsewhere.
const name=identity+'.pkg';
const dist=renderDistribution({...c,packageRef:name,productStyle:true})
.replace('    <choices-outline>', '    <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>\n    <choices-outline>');
await writeXar(output,[{name:'Distribution',parts:[Buffer.from(dist)],compress:true},
    {name,children:[{name:'Bom',parts:[c.bom],compress:true},{name:'Payload',parts:c.payload},
    {name:'PackageInfo',parts:[Buffer.from(info)],compress:true}]}]);

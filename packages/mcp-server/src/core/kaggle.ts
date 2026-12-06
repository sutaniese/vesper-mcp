import fs from "node:fs";
import path from "node:path";
import { downloadFile, kaggleBase } from "./providers.js";
import { python } from "./python.js";
import { writeJson } from "./storage.js";
export async function downloadKaggle(id:string,directory:string){
    const archive=path.join(directory,'download.zip');
    await downloadFile(`${kaggleBase()}/datasets/download/${id}`,archive);
    const extracted=await python('extract',{path:archive,output_dir:directory});
    const manifest_path=path.join(directory,'download-manifest.json');
    writeJson(manifest_path,{dataset:id,source:'kaggle',files:extracted.files,warnings:extracted.warnings});
    return {files:extracted.files,warnings:extracted.warnings,manifest_path};
}

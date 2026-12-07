import { Injectable } from "@nestjs/common";
import { AppEnv, loadEnv } from "./env";

@Injectable()
export class AppConfig {
  readonly env: AppEnv;

  constructor() {
    this.env = loadEnv();
  }
}

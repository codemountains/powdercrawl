{
  description = "Powdercrawl development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { nixpkgs, ... }:
    let
      # Nixpkgs 26.11 dropped x86_64-darwin.
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];

      forAllSystems =
        callback:
        builtins.listToAttrs (
          map (
            system:
            let
              pkgs = import nixpkgs {
                inherit system;
                # Terraform's Business Source License is unfree in nixpkgs.
                config.allowUnfreePredicate = pkg: nixpkgs.lib.getName pkg == "terraform";
              };
            in
            {
              name = system;
              value = callback pkgs;
            }
          ) systems
        );

      # HashiCorp's release binary rather than nixpkgs' source build, so that the infra shell
      # starts quickly and local runs and CI use the same version. The checksums are from the
      # release's SHA256SUMS file.
      terraform =
        pkgs:
        let
          version = "1.17.3";
          release =
            {
              aarch64-darwin = {
                platform = "darwin_arm64";
                sha256 = "1ec818694f4905a016f34daf131ea6e8a058d1c8fb031eca3b63a19d1f22d184";
              };
              aarch64-linux = {
                platform = "linux_arm64";
                sha256 = "f776c79bfd8ab9c2ddef36a2a2c27b8b44f9cd0ab56f7e6ce1e39e5884a985db";
              };
              x86_64-linux = {
                platform = "linux_amd64";
                sha256 = "c020da3e2b9e6ab1484119034bfe4233aa2b1669fc10e2455edded020ccd0510";
              };
            }
            .${pkgs.stdenv.hostPlatform.system};
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "terraform";
          inherit version;
          src = pkgs.fetchurl {
            url = "https://releases.hashicorp.com/terraform/${version}/terraform_${version}_${release.platform}.zip";
            inherit (release) sha256;
          };
          nativeBuildInputs = [ pkgs.unzip ];
          sourceRoot = ".";
          # Stripping would invalidate the macOS code signature.
          dontFixup = true;
          installPhase = ''
            runHook preInstall
            install -Dm755 terraform "$out/bin/terraform"
            runHook postInstall
          '';
          meta = {
            license = pkgs.lib.licenses.bsl11;
            mainProgram = "terraform";
          };
        };

      # Node.js must satisfy `engines` in package.json, and its bundled npm `devEngines`.
      # npm installs everything else, including Wrangler and Biome.
      developmentTools =
        pkgs: with pkgs; [
          deadnix
          gh
          jq
          nixfmt
          nodejs_24
          statix
          unzip
        ];
    in
    {
      devShells = forAllSystems (
        pkgs:
        let
          # No C toolchain: npm downloads prebuilt binaries, and on macOS the compiler's SDK
          # variables break Xcode command line tools such as /usr/bin/git.
          default = pkgs.mkShellNoCC {
            packages = developmentTools pkgs;
          };
        in
        {
          inherit default;

          # A separate shell, so that only the infra/ procedures and workflows download Terraform.
          infra = pkgs.mkShellNoCC {
            inputsFrom = [ default ];
            packages = [ (terraform pkgs) ];
          };
        }
      );

      formatter = forAllSystems (
        pkgs:
        pkgs.writeShellApplication {
          name = "nixfmt";
          runtimeInputs = [ pkgs.nixfmt ];
          text = ''
            if [ "$#" -eq 0 ]; then
              exec nixfmt flake.nix
            fi

            exec nixfmt "$@"
          '';
        }
      );

      checks = forAllSystems (pkgs: {
        nix-quality =
          pkgs.runCommandLocal "powdercrawl-nix-quality"
            {
              nativeBuildInputs = with pkgs; [
                deadnix
                nixfmt
                statix
              ];
            }
            ''
              nixfmt --check ${./flake.nix}
              statix check ${./flake.nix}
              deadnix --fail ${./flake.nix}

              touch "$out"
            '';
      });
    };
}

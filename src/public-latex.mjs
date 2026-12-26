import {expandedIntegralVariations,integralEditorMacro,integralMacroName} from './integral-templates.mjs';

const integrals=Object.fromEntries(expandedIntegralVariations.map(variation=>[
  integralMacroName(variation),integralEditorMacro(variation).def,
]));

// The desktop bundle installs this same converter before MathLive's public
// clipboard hooks. Its structured atom clipboard keeps native edit metadata.
export function cmykToHex([c,m,y,k]){
  return '#'+[c,m,y].map(v=>Math.round(255*(1000-v)*(1000-k)/1e6).toString(16).padStart(2,'0')).join('');
}

function createConverter(integrals,cmykToHex){
  const control=/^\\(?:[A-Za-z]+|[^\n])/u;
  const primes={mtembD:1,mtembE:2,mtembQ:3};
  const marks={
    A:'\\dot',B:'\\ddot',C:'\\dddot',F:'\\overset{\\backprime}',G:'\\tilde',
    H:'\\hat',I:'\\not',J:'\\vec',K:'\\overleftarrow',L:'\\overleftrightarrow',
    M:'\\overset{\\rightharpoonup}',N:'\\overset{\\leftharpoonup}',O:'\\sout',
    P:'\\bar',R:'\\overset{\\frown}',S:'\\overset{\\smile}',T:'\\xcancel',
    U:'\\cancel',V:'\\bcancel',W:'\\ddddot',X:'\\underset{\\cdot}',
    Y:'\\underset{\\cdot\\cdot}',Z:'\\underset{\\cdot\\cdot\\cdot}',
    AA:'\\underset{\\cdot\\cdot\\cdot\\cdot}',AB:'\\underline',AC:'\\underset{\\sim}',
    AD:'\\underset{\\frown}',AE:'\\underset{\\smile}',AF:'\\underrightarrow',
    AG:'\\underleftarrow',AH:'\\underleftrightarrow',AI:'\\underset{\\rightharpoondown}',
    AJ:'\\underset{\\leftharpoondown}',
  };
  const arities={
    mtcmyk:5,mtspace:1,mtpartition:3,mtslot:2,mtfont:3,mtstix:4,mtmissing:5,mtpile:3,mtmatrix:4,mtfrac:3,mtbigop:6,
    mtjstat:1,mtdoublearrow:3,mtdoubleoverline:1,mtdoubleunderline:1,
    elrows:2,elruler:3,eltab:0,sfrac:2,underrightharpoon:1,
  };
  const integralOperators={
    '∫∫':'\\iint','∫∫∫':'\\iiint','∮':'\\oint','∯':'\\oiint','∰':'\\oiiint',
    '∲':'\\varointclockwise','∳':'\\ointctrclockwise',
  };

  function argument(text,start){
    while(/\s/.test(text[start]??''))start++;
    if(text[start]==='{'){
      let depth=1;
      for(let end=start+1;end<text.length;end++){
        if(text[end]==='\\')end++;
        else if(text[end]==='{')depth++;
        else if(text[end]==='}'&&--depth===0)return {value:text.slice(start+1,end),end:end+1};
      }
      return null;
    }
    const code=text.codePointAt(start);
    const value=text[start]==='\\'?text.slice(start).match(control)?.[0]:code===undefined?'':String.fromCodePoint(code);
    return value&&!'{}^_&%'.includes(value)?{value,end:start+value.length}:null;
  }

  function argumentsAt(text,index,count){
    const values=[];
    for(let i=0;i<count;i++){
      const next=argument(text,index);
      if(!next)return null;
      values.push(next.value);index=next.end;
    }
    return {values,end:index};
  }

  function limits(variation,below,above){
    return (variation&16?'_{'+below+'}':'')+(variation&32?'^{'+above+'}':'');
  }

  function fraction(numerator,denominator,small=false){
    return (small?'\\tfrac':'\\frac')+'{'+numerator+'}{'+denominator+'}';
  }

  function replacement(name,values){
    if(Object.hasOwn(integrals,name))return integrals[name].replace(/#([234])/g,(_,i)=>values[i-1]);
    if(name.startsWith('mtemb'))return marks[name.slice(5)]+'{'+values[0]+'}';
    const [first,second,third,fourth,below,above]=values;
    switch(name){
      case 'mtcmyk':return '\\textcolor{'+cmykToHex(values.slice(0,4).map(Number))+'}{'+below+'}';
      case 'mtspace':return first==='1'?'{}':'\\,';
      case 'mtslot':
        if(first==='7')return '\\mathbf{'+second+'}';
        if(first==='1'||first==='2')return '\\mathrm{'+second+'}';
        return second;
      case 'mtfont':{
        const command=['mathrm','mathbf','mathit','boldsymbol'][Number(second)];
        return command?'\\'+command+'{'+third+'}':third;
      }
      case 'mtstix':case 'mtmatrix':return fourth;
      case 'mtpartition':case 'mtpile':return third;
      case 'elrows':return second;
      case 'elruler':return values.slice(3).join('\\quad ');
      case 'eltab':return '\\quad ';
      case 'mtmissing':return '\\square';
      case 'mtjstat':return '\\overgroup{'+first+'}';
      case 'mtdoubleoverline':return '\\overline{\\overline{'+first+'}}';
      case 'mtdoubleunderline':return '\\underline{\\underline{'+first+'}}';
      // Public text exports one fraction with two operands. Diagonal layout
      // remains in the editor and structured clipboard metadata.
      case 'sfrac':return fraction(first,second);
      case 'underrightharpoon':return '\\underset{\\rightharpoonup}{'+first+'}';
      case 'mtfrac':return fraction(second,third,!!(Number(first)&1));
      case 'mtbigop':{
        const variation=Number(second),stacked=first==='22',glyph=third.trim();
        const integral=Object.hasOwn(integralOperators,glyph)?integralOperators[glyph]:undefined;
        const doubleBound=stacked?variation===0x70:first==='21'&&variation===0x30;
        const singleSideBound=first==='21'&&(variation===0x10||variation===0x20);
        // A mathop around the named integral distinguishes an authored
        // single limit from a single bound on native T21.
        const operator=glyph==='\\oplus'?'\\bigoplus':integral&&doubleBound?integral:'\\mathop{'+(integral&&singleSideBound?integral:third)+'}';
        return operator+(stacked?'\\limits':'\\nolimits')+limits(variation,below,above)+'{'+fourth+'}';
      }
      case 'mtdoublearrow':{
        const variation=Number(first);
        let arrow=(variation&3)===2?'\\rightleftharpoons':'\\rightleftarrows';
        if(variation&8)arrow='\\underset{'+third+'}{'+arrow+'}';
        if(variation&4)arrow='\\overset{'+second+'}{'+arrow+'}';
        return arrow;
      }
    }
  }

  return function publicEquationLatex(text,styleResolver){
    if(typeof text!=='string'||!text.includes('\\'))return text;
    let result='',index=0;
    while(index<text.length){
      if(text[index]==='%'){
        const end=text.indexOf('\n',index);
        if(end<0)return result+text.slice(index);
        result+=text.slice(index,end+1);index=end+1;
        continue;
      }
      if(text[index]!=='\\'){result+=text[index++];continue;}
      const command=text.slice(index).match(control)?.[0]??'\\',name=command.slice(1);
      index+=command.length;
      if(name==='text'||name==='textrm'){
        const literal=argument(text,index);
        result+=command+(literal?text.slice(index,literal.end):'');
        if(literal)index=literal.end;
        continue;
      }
      const prime=Object.hasOwn(primes,name)?primes[name]:0,mark=name.startsWith('mtemb')&&Object.hasOwn(marks,name.slice(5));
      const count=Object.hasOwn(arities,name)?arities[name]:Object.hasOwn(integrals,name)?4:prime||mark?1:undefined;
      if(count===undefined){result+=command;continue;}
      let args=argumentsAt(text,index,count);
      if(!args)continue;
      if(name==='elruler'){
        const rows=Number(args.values[2]),parts=Number.isInteger(rows)&&rows>=1&&rows<=256?argumentsAt(text,args.end,rows):null;
        if(!parts)continue;
        args={values:args.values.concat(parts.values),end:parts.end};
      }
      const convert=value=>publicEquationLatex(value,styleResolver);
      const values=args.values.map(convert);
      let output;
      if(prime){
        const body=values[0].trim(),base=/^(?:[\p{L}\p{N}]|\\[A-Za-z]+)$/u.test(body)?body:'{'+body+'}';
        let lower,upper;
        for(let slot=0;slot<2;slot++){
          const token=text.slice(args.end).match(/^\s*([_^])/);
          if(!token||(token[1]==='_'?lower:upper))break;
          const script=argument(text,args.end+token[0].length);
          if(!script)break;
          if(token[1]==='_')lower=script;else upper=script;
          args.end=script.end;
        }
        const sub=lower?'_{'+convert(lower.value)+'}':'';
        output=upper?base+sub+'^{'+('\\prime ').repeat(prime)+convert(upper.value)+'}':base+"'".repeat(prime)+sub;
        if(/[\^_]\s*$/.test(result))output='{'+output+'}';
      }else{
        // Only the portable renderer has the native font table. Clipboard
        // conversion keeps the widely supported public TeX spellings.
        const resolved=typeof styleResolver==='function'&&(name==='mtfont'||name==='mtslot')
          ?styleResolver(name,values):undefined;
        output=resolved??replacement(name,values);
        if(name==='mtslot'&&output===values[1]){
          if(/[_^]\s*$/.test(result)||/^\s*[_^']/.test(text.slice(args.end))&&!/^(?:[\p{L}\p{N}]|\\[A-Za-z]+)$/u.test(output.trim()))output='{'+output+'}';
          else if(/\\[A-Za-z]+$/.test(result)&&/^[A-Za-z]/.test(output))output=' '+output;
        }
      }
      result+=output;
      if(/\\[A-Za-z]+$/.test(output)&&/[A-Za-z]/.test(text[args.end]??''))result+=' ';
      index=args.end;
    }
    return result;
  };
}

export const publicEquationLatex=createConverter(integrals,cmykToHex);
export function publicLatexBrowserScript(){
  return 'globalThis.publicEquationLatex=('+createConverter+')('+JSON.stringify(integrals)+','+cmykToHex+');\n';
}
